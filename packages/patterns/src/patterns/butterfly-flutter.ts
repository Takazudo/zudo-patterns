import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    type: 'slider',
    key: 'flapCycles',
    label: 'Flap Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * butterfly-flutter — a tiling of butterflies seen from above, their paired
 * wings opening and closing as they flap. The wings are mirrored teardrop pairs
 * drawn with a horizontal squash that tracks the flap, so they appear to beat
 * up out of the plane and flatten back down.
 *
 * Motion: wingOpen = ½+½·cos(phase + cellOffset) drives a horizontal scale on
 * each wing pair (1 = full spread, →0 = edge-on) so the wings beat fully open to
 * edge-on and back once per cycle; the cell offset staggers the beat across the
 * grid. Loop closes at t=4s.
 */
// scheme-mode: indexed — each butterfly's wings + body take rotating fgColors
export const butterflyFlutter: PatternGenerator = {
  name: 'butterfly-flutter',
  displayName: 'Butterfly Flutter',
  description: 'A tiling of top-down butterflies whose mirrored teardrop wings beat open and edge-on, the wingbeats staggered across the grid',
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
    const flapCycles = Math.round(getParam(options, paramDefs, 'flapCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, flapCycles);

    // Granularity sizes the butterflies — coarser knob = larger, fewer.
    const cell = (width / cols) * Math.min(1.5, granularity);
    const colsN = Math.max(1, Math.ceil(width / cell) + 1);
    const rowsN = Math.max(1, Math.ceil(height / cell) + 1);
    const wing = cell * 0.34;

    const drawWing = (s: number): void => {
      // One wing as a teardrop fan to the right of the body, scaled by open factor.
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(wing * 0.9 * s, -wing * 0.9, wing * s, -wing * 0.1);
      ctx.quadraticCurveTo(wing * 0.9 * s, wing * 0.8, 0, wing * 0.4);
      ctx.closePath();
      ctx.fill();
    };

    let idx = 0;
    for (let r = 0; r < rowsN + 4; r++) {
      if (r >= rowsN) break;
      for (let c = 0; c < colsN + 4; c++) {
        if (c >= colsN) break;
        const cx = c * cell + cell * 0.5;
        const cy = r * cell + cell * 0.5;
        const offset = (c + r) * 0.8;
        const open = (0.5 + 0.5 * Math.cos(phase + offset)) * 0.85 + 0.15;
        const color = palette[idx % palette.length];
        const accent = palette[(idx + 2) % palette.length];

        ctx.save();
        ctx.translate(cx, cy);

        // Right wings.
        ctx.fillStyle = color;
        ctx.save();
        ctx.scale(open, 1);
        drawWing(1);
        ctx.fillStyle = accent;
        ctx.save();
        ctx.scale(1, -1);
        drawWing(0.7);
        ctx.restore();
        ctx.restore();

        // Left wings (mirror).
        ctx.fillStyle = color;
        ctx.save();
        ctx.scale(-open, 1);
        drawWing(1);
        ctx.fillStyle = accent;
        ctx.save();
        ctx.scale(1, -1);
        drawWing(0.7);
        ctx.restore();
        ctx.restore();

        // Body.
        ctx.fillStyle = palette[(idx + 1) % palette.length];
        ctx.beginPath();
        ctx.ellipse(0, 0, wing * 0.12, wing * 0.6, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.restore();
        idx++;
      }
    }
  },
};
