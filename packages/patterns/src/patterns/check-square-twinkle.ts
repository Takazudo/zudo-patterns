import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 8,
    max: 44,
    step: 1,
    defaultValue: 20,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'slider',
    key: 'floor',
    label: 'Dim Floor',
    min: 0.1,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Check Color',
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
 * check-square-twinkle — a checkerboard whose filled squares twinkle out of phase:
 * each check tile is assigned a fixed random phase offset (seeded), and its alpha
 * oscillates between `floor` and full on its own schedule, so the board glitters
 * like a field of scattered lights. Phases wrap a whole number of cycles per loop →
 * seamless. Distinct from check-shimmer (a coherent sweep) — here each square owns an
 * INDEPENDENT random twinkle phase, producing scattered rather than directional flicker.
 */
// scheme-mode: minimal-2 — bg + one fg color; each check square's alpha twinkles independently
export const checkSquareTwinkle: PatternGenerator = {
  name: 'check-square-twinkle',
  displayName: 'Check Square Twinkle',
  description: 'A checkerboard whose squares glitter out of phase like scattered lights, each tile twinkling on its own seeded schedule',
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
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = getParam(options, paramDefs, 'cellSize') / granularity;
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const floor = getParam(options, paramDefs, 'floor');
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const fg = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Deterministic per-cell phase offsets — drawn once from the seeded stream so
    // the twinkle layout is stable for a given seed. Whole-cycle phase keeps the
    // per-cell cosine seamless at the loop boundary regardless of offset.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const offset = rand() * Math.PI * 2;
        if ((row + col) % 2 !== 0) continue;
        const a = floor + (1 - floor) * (1 - Math.cos(phase + offset)) / 2;
        ctx.fillStyle = withAlpha(fg, a);
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
