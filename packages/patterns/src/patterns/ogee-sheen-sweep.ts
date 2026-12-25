import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Ogee Columns',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'rows',
    label: 'Ogee Rows',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'sheenWidth',
    label: 'Sheen Width',
    min: 0.1,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.25,
  },
  granularityParam(),
];

/**
 * ogee-sheen-sweep — a static lattice of S-curved ogee tiles over which a bright
 * diagonal sheen band sweeps repeatedly, lighting up the tiles it crosses as
 * though raking light were travelling across an embossed wallpaper.
 *
 * Motion: a moving diagonal coordinate `sweep` (integer cycles over the 4s loop)
 * selects which tiles brighten; the lattice geometry is fixed, only the highlight
 * travels (seamless). rand only sets tile colours.
 */
// scheme-mode: indexed — ogee tiles cycle through fgColors, lit tiles brightened
export const ogeeSheenSweep: PatternGenerator = {
  name: 'ogee-sheen-sweep',
  displayName: 'Ogee Sheen Sweep',
  description: 'A lattice of S-curved ogee tiles over which a bright diagonal sheen band sweeps repeatedly, lighting up the tiles it crosses',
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
    const rows = Math.round(getParam(options, paramDefs, 'rows'));
    const sheenWidth = getParam(options, paramDefs, 'sheenWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity packs more (smaller) ogee tiles into the same area.
    const nCols = Math.max(2, Math.round(cols * granularity));
    const nRows = Math.max(2, Math.round(rows * granularity));
    const phase = loopPhase(options.timeSec, 4, 1);

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cellW = width / nCols;
    const cellH = height / nRows;
    // Sweep position normalised 0..1 along the diagonal.
    const sweep = phase / (Math.PI * 2);

    for (let row = 0; row <= nRows; row++) {
      for (let col = 0; col <= nCols; col++) {
        const cx = col * cellW + (row % 2 ? cellW / 2 : 0);
        const cy = row * cellH;
        // Diagonal coordinate of this tile, normalised.
        const diag = ((col / nCols + row / nRows) / 2 + 1) % 1;
        const dist = Math.abs(((diag - sweep + 1.5) % 1) - 0.5);
        const lit = dist < sheenWidth;
        const base = palette[(row + col) % palette.length];
        ctx.fillStyle = lit ? lighten(base, 0.4 * (1 - dist / sheenWidth)) : base;
        // Ogee tile: two opposing quarter arcs forming an S between corners.
        const r = Math.min(cellW, cellH) * 0.7;
        ctx.beginPath();
        ctx.moveTo(cx - cellW / 2, cy);
        ctx.arc(cx - cellW / 2, cy + cellH / 2, r * 0.5, -Math.PI / 2, 0);
        ctx.arc(cx + cellW / 2, cy + cellH / 2, r * 0.5, Math.PI, Math.PI / 2, true);
        ctx.lineTo(cx + cellW / 2, cy + cellH);
        ctx.lineTo(cx - cellW / 2, cy + cellH);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
