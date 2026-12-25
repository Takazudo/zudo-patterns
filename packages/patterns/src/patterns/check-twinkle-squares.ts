import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 6,
    max: 36,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'twinkleCycles',
    label: 'Twinkle Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  {
    type: 'select',
    key: 'fgColorIndex',
    label: 'Square Color',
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
 * check-twinkle-squares — a checkerboard whose "on" squares twinkle out of phase:
 * each cell is assigned a fixed phase offset from a hash of its (col, row) so it
 * brightens and dims on its own schedule, scattering sparkles across the board
 * like sun on sequins. The phase offsets are structural (hash-derived, not from
 * rand for motion) and the global clock is loop-seamless. Distinct from
 * check-breathing-scale (cells pulse SIZE in unison; here they pulse BRIGHTNESS
 * out of sync) and from shimmer (a coherent diagonal crest vs. scattered blink).
 */
// scheme-mode: minimal-2 — one fg color, per-cell brightness twinkles out of phase
export const checkTwinkleSquares: PatternGenerator = {
  name: 'check-twinkle-squares',
  displayName: 'Check Twinkle Squares',
  description: 'Checkerboard squares twinkling out of phase like sun glinting on scattered sequins, each cell on its own brightness schedule',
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
    const twinkleCycles = Math.round(getParam(options, paramDefs, 'twinkleCycles'));
    const fgColorIndex = Math.round(getParam(options, paramDefs, 'fgColorIndex'));
    const base = fgColors[wrapIndex(fgColorIndex, fgColors.length)];

    const phase = loopPhase(options.timeSec, 4, twinkleCycles);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        if ((row + col) % 2 !== 0) continue;
        // Deterministic per-cell phase offset (no rand) — a hash of the position.
        const cellHash = Math.sin(col * 12.9898 + row * 78.233) * 43758.5453;
        const cellPhase = (cellHash - Math.floor(cellHash)) * Math.PI * 2;
        const twinkle = (1 + Math.sin(phase + cellPhase)) / 2;
        ctx.fillStyle = lerpColor(base, '#ffffff', twinkle * 0.85);
        ctx.fillRect(col * cell + ox, row * cell + oy, cell, cell);
      }
    }
  },
};
