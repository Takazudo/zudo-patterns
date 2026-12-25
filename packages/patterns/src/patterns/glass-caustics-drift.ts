import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Caustic Cells',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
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
 * glass-caustics-drift — interfering light caustics, the rippling bright web
 * cast through textured glass, sampled per-cell and drifting across the canvas.
 *
 * Motion: two sine fields of differing frequency are phase-shifted by the loop
 * phase; their product peaks form the wandering caustic web. Integer cycles
 * over 4s keep t=0 ≡ t=4s. Brightest cells glow white over a tinted base.
 */
// scheme-mode: indexed — each cell's base is a fgColor, brightened by the caustic intensity at its centre
export const glassCausticsDrift: PatternGenerator = {
  name: 'glass-caustics-drift',
  displayName: 'Glass Caustics Drift',
  description: 'A rippling caustic light web cast through textured glass, its bright nodes drifting and re-forming across a tinted cell grid',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity multiplies the sampled cell grid resolution.
    const cols = Math.max(2, Math.round(cells * granularity));
    const rows = cols;
    const palette = fgColors.length > 0 ? fgColors : [bg];

    const phase = loopPhase(options.timeSec, 4, driftCycles);
    const cw = width / cols;
    const ch = height / rows;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const u = (c + 0.5) / cols;
        const v = (r + 0.5) / rows;
        // Two travelling sine fields; product gives a wandering caustic web.
        const a = Math.sin(u * 9 + phase) + Math.sin(v * 7 - phase);
        const b = Math.sin((u + v) * 6 + phase * 0.5);
        const intensity = Math.max(0, (a * 0.5 + b) * 0.5);
        const base = palette[(r * cols + c) % palette.length];
        ctx.fillStyle = lerpColor(base, '#ffffff', Math.min(1, intensity));
        ctx.fillRect(c * cw, r * ch, cw + 1, ch + 1);
      }
    }
  },
};
