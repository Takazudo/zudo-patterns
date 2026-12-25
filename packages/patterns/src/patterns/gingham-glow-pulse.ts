import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Band Cell Size',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 24,
  },
  {
    type: 'slider',
    key: 'bandAlpha',
    label: 'Band Alpha',
    min: 0.3,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'glowCycles',
    label: 'Glow Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Band Color',
    options: [
      { value: 0, label: '1' },
      { value: 1, label: '2' },
      { value: 2, label: '3' },
      { value: 3, label: '4' },
      { value: 4, label: '5' },
      { value: 5, label: '6' },
      { value: 6, label: '7' },
    ],
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * gingham-glow-pulse — the crossed-translucent-bands gingham weave, but the
 * double-band INTERSECTIONS pulse with a brightened glow: the dense knots where
 * vertical and horizontal threads cross flush toward a lightened tint and back
 * over the loop, so the woven grid seems lit from within at the crossings. The
 * band alpha stays fixed; only the intersection overlay glow breathes. Distinct
 * from gingham-fade-cycle (which breathes the BAND alpha, not an intersection glow).
 */
// scheme-mode: minimal-2 — one band color; the crossing knots pulse a brightened glow
export const ginghamGlowPulse: PatternGenerator = {
  name: 'gingham-glow-pulse',
  displayName: 'Gingham Glow Pulse',
  description: 'A gingham weave whose dense thread crossings flush with an inner glow and dim again, lighting the grid from within at the knots',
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
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') / granularity;
    const bandAlpha = getParam(options, paramDefs, 'bandAlpha');
    const glowCycles = Math.round(getParam(options, paramDefs, 'glowCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // glow ∈ [0, 1], cosine-eased so t=0 ≡ t=4s (no glow) — seamless.
    const phase = loopPhase(options.timeSec, 4, glowCycles);
    const glow = (1 - Math.cos(phase)) / 2;
    const glowColor = lighten(fg, 0.5);

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Base woven bands (fixed alpha).
    ctx.fillStyle = withAlpha(fg, bandAlpha);
    for (let col = -2; col < cols; col++) {
      if (col % 2 === 0) ctx.fillRect(col * cell + ox, 0, cell, height);
    }
    for (let row = -2; row < rows; row++) {
      if (row % 2 === 0) ctx.fillRect(0, row * cell + oy, width, cell);
    }

    // Pulsing glow overlay at the double-band crossings only.
    ctx.fillStyle = withAlpha(glowColor, bandAlpha * glow);
    for (let row = -2; row < rows; row++) {
      if (row % 2 !== 0) continue;
      for (let col = -2; col < cols; col++) {
        if (col % 2 !== 0) continue;
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
