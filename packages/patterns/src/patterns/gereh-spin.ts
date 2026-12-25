import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Knot Cells',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * gereh-spin — a grid of "gereh" (Persian geometric knot) units, each an
 * interlaced eight-point star woven from straight struts. Alternate cells
 * counter-rotate so the lattice locks and unlocks like a turning mechanism.
 *
 * Motion: each knot rotates by ±phase (checkerboard sign) on a single cycle,
 * so the knots return to their start at t=4s (seamless interlock).
 */
// scheme-mode: indexed — strut ink from fgColors, brightened on the spin beat
export const gerehSpin: PatternGenerator = {
  name: 'gereh-spin',
  displayName: 'Gereh Spin',
  description: 'A lattice of interlaced Persian gereh knot-stars where adjacent eight-point knots counter-rotate, locking and unlocking the strapwork like a slow turning mechanism',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(cells * granularity));
    const cellW = width / cols;
    const rows = Math.max(2, Math.round(height / cellW));
    const cellH = height / rows;

    const phase = loopPhase(options.timeSec, 4, 1);

    ctx.lineCap = 'round';
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cx = (c + 0.5) * cellW;
        const cy = (r + 0.5) * cellH;
        const rad = Math.min(cellW, cellH) * 0.46;
        const sign = (r + c) % 2 === 0 ? 1 : -1;
        const rot = sign * phase;
        const beat = 0.5 + 0.5 * Math.sin(phase * 2 - (r + c));
        const ink = palette[(r + c) % palette.length];
        const accent = palette[(r + c + 1) % palette.length];
        ctx.strokeStyle = lerpColor(lerpColor(ink, bg, 0.2), accent, beat * 0.6);
        ctx.lineWidth = Math.max(1, rad * 0.12);

        // Two squares rotated 45° = eight-point gereh star.
        for (let q = 0; q < 2; q++) {
          const base = rot + (q * Math.PI) / 4;
          ctx.beginPath();
          for (let k = 0; k <= 4; k++) {
            const a = base + (k / 4) * Math.PI * 2;
            const px = cx + Math.cos(a) * rad;
            const py = cy + Math.sin(a) * rad;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        ctx.fillStyle = lerpColor(ink, accent, beat);
        ctx.beginPath();
        ctx.arc(cx, cy, rad * 0.16, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
