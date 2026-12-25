import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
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
    key: 'maxAlpha',
    label: 'Peak Band Alpha',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  {
    type: 'slider',
    key: 'fadeCycles',
    label: 'Fade Cycles',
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
 * gingham-fade-cycle — the classic two-translucent-crossed-bands gingham weave,
 * but the band opacity breathes: the vertical and horizontal stripes fade from
 * faint to saturated and back over the loop, so the woven cloth seems to soak
 * up and release dye. The 3-tone overlap structure (plain / single-band /
 * double-band) is preserved at every frame. Distinct from the static gingham
 * (alpha is animated, not fixed) and from check-color-swap-pulse (translucent
 * crossed BANDS, not opaque alternating squares).
 */
// scheme-mode: minimal-2 — one translucent band color, alpha breathes over time
export const ginghamFadeCycle: PatternGenerator = {
  name: 'gingham-fade-cycle',
  displayName: 'Gingham Fade Cycle',
  description: 'Crossed translucent gingham bands fading from faint to saturated and back, as if the woven cloth soaks up and releases dye',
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
    const maxAlpha = getParam(options, paramDefs, 'maxAlpha');
    const fadeCycles = Math.round(getParam(options, paramDefs, 'fadeCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    // alpha ∈ [0.1·max, max], cosine-eased so t=0 ≡ t=4s (faint) — seamless.
    const phase = loopPhase(options.timeSec, 4, fadeCycles);
    const alpha = maxAlpha * (0.1 + 0.9 * (1 - Math.cos(phase)) / 2);

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.fillStyle = withAlpha(fg, alpha);
    for (let col = -2; col < cols; col++) {
      if (col % 2 === 0) ctx.fillRect(col * cell + ox, 0, cell, height);
    }
    for (let row = -2; row < rows; row++) {
      if (row % 2 === 0) ctx.fillRect(0, row * cell + oy, width, cell);
    }
  },
};
