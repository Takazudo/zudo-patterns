import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 20,
    max: 110,
    step: 2,
    defaultValue: 46,
  },
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Highlight Band',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.28,
  },
  granularityParam(),
];

/**
 * cell-sweep-highlight — a quiet grid of empty cells with a diagonal highlight
 * band sweeping across it. Cells inside the moving band fill with a translucent
 * colour, so a bright diagonal stripe glides over the lattice and wraps around.
 *
 * Motion: the band centre travels across the (normalized) diagonal axis over the
 * loop, wrapping modulo 1 so the sweep is seamless.
 */
// scheme-mode: indexed — grid lines + swept cell fill from fgColors
export const cellSweepHighlight: PatternGenerator = {
  name: 'cell-sweep-highlight',
  displayName: 'Cell Sweep Highlight',
  description: 'A diagonal band of light glides across a grid, lighting up each cell it passes over before moving on',
  paramDefs,

  animatable: {
    defaultDurationMs: 4500,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(8, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const lineColor = palette[0];
    const glowColor = palette[palette.length > 1 ? 1 : 0];

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Sweep centre in [0,1) along the diagonal axis.
    const sweep = loopPhase(options.timeSec, 4.5, 1) / (Math.PI * 2);

    // Highlighted cells first.
    for (let r = -2; r < rows - 2; r++) {
      for (let c = -2; c < cols - 2; c++) {
        // Diagonal coordinate of this cell, normalized.
        const diag = ((c + r) / (cols + rows)) % 1;
        let d = Math.abs(diag - sweep);
        d = Math.min(d, 1 - d); // wrap distance on the unit circle
        if (d > bandWidth) continue;
        const intensity = 1 - d / bandWidth;
        const x = c * cell + ox;
        const y = r * cell + oy;
        ctx.fillStyle = withAlpha(glowColor, 0.15 + 0.6 * intensity);
        ctx.fillRect(x, y, cell, cell);
      }
    }

    // Grid lines on top.
    ctx.strokeStyle = withAlpha(lineColor, 0.5);
    ctx.lineWidth = 1;
    for (let c = -2; c < cols - 2; c++) {
      const x = c * cell + ox;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let r = -2; r < rows - 2; r++) {
      const y = r * cell + oy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
