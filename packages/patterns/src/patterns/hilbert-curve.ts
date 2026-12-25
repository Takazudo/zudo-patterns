import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'order',
    label: 'Order',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
    // order sets n = 2^order cells per side — the primary structure-defining
    // integer (moral equivalent of `divisions`). Key lacks a structural
    // substring so the heuristic says 'stepped'; override to 'structural' to
    // match koch's `depth` (same recursion-order re-seed semantics).
    modulationProfile: 'structural',
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  // Color cycle density: segments per color = pts.length / (fgColors.length * cycleDensity).
  // Default 3 preserves hardcoded value. seedRandomize:false.
  { type: 'slider', key: 'cycleDensity', label: 'Cycle Density', min: 1, max: 8, step: 1, defaultValue: 3, advanced: true },
  // Canvas margin as fraction of min dimension. Default 0.06 = hardcoded value.
  { type: 'slider', key: 'marginFrac', label: 'Margin', min: 0, max: 0.15, step: 0.01, defaultValue: 0.06, advanced: true },
  // Starting color index in the fg cycle. seedRandomize:true = rng-choice.
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_ORDER = 7;

/**
 * Build a Hilbert space-filling curve as an ordered list of grid points
 * via the classic d2xy mapping. n = 2^order cells per side.
 */
function hilbertPoints(order: number): Array<[number, number]> {
  const n = 1 << order;
  const total = n * n;
  const pts: Array<[number, number]> = [];
  for (let d = 0; d < total; d++) {
    let rx: number;
    let ry: number;
    let t = d;
    let x = 0;
    let y = 0;
    for (let s = 1; s < n; s <<= 1) {
      rx = 1 & (t >> 1);
      ry = 1 & (t ^ rx);
      // rotate quadrant
      if (ry === 0) {
        if (rx === 1) {
          x = s - 1 - x;
          y = s - 1 - y;
        }
        const tmp = x;
        x = y;
        y = tmp;
      }
      x += s * rx;
      y += s * ry;
      t >>= 2;
    }
    pts.push([x, y]);
  }
  return pts;
}

// scheme-mode: semantic — bg fill + continuous Hilbert polyline stroked in fg pool colors
export const hilbertCurve: PatternGenerator = {
  name: 'hilbert-curve',
  displayName: 'Hilbert Curve',
  description: 'One continuous winding line that folds back on itself to neatly fill the whole square, never touching or crossing',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseOrder = getParam(options, paramDefs, 'order');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cycleDensity = getParam(options, paramDefs, 'cycleDensity');
    const marginFrac = getParam(options, paramDefs, 'marginFrac');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    // Hard cap, then nudge by granularity so finer = more detail, but never explode.
    const order = Math.max(2, Math.min(MAX_ORDER, baseOrder + Math.round(Math.log2(Math.max(0.25, granularity)))));
    const pts = hilbertPoints(order);

    const n = 1 << order;
    // cell size so the curve fills the canvas with a small margin
    const margin = Math.min(width, height) * marginFrac;
    const cell = (Math.min(width, height) - 2 * margin) / (n - 1);
    const offX = (width - cell * (n - 1)) / 2;
    const offY = (height - cell * (n - 1)) / 2;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Stroke the curve in colored segments cycling through the fg pool.
    const segPerColor = Math.max(1, Math.floor(pts.length / Math.max(1, fgColors.length * cycleDensity)));
    // colorStart is seed-randomized via selectIsRandomized (seedRandomize:true).
    let colorIdx = Math.floor(colorStart) % fgColors.length;

    for (let i = 0; i < pts.length - 1; i++) {
      if (i % segPerColor === 0) {
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        ctx.moveTo(offX + pts[i][0] * cell, offY + pts[i][1] * cell);
      }
      ctx.lineTo(offX + pts[i + 1][0] * cell, offY + pts[i + 1][1] * cell);
      if ((i + 1) % segPerColor === 0 || i === pts.length - 2) {
        ctx.stroke();
      }
    }
  },
};
