import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'order',
    label: 'Order',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
    modulationProfile: 'structural',
  },
  {
    key: 'tilesPerSide',
    label: 'Tiles Per Side',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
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
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_ORDER = 6;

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

/**
 * Hilbert Curve Weave — a grid of Hilbert space-filling curve tiles, each
 * stroked as a colored winding polyline. Mirroring alternate tiles makes the
 * curves interlock at tile seams into a continuous woven texture.
 */
// scheme-mode: semantic — bg fill + Hilbert tile polylines stroked in fg pool colors
export const hilbertCurveWeave: PatternGenerator = {
  name: 'hilbert-curve-weave',
  displayName: 'Hilbert Curve Weave',
  description: 'A tiled grid of interlocking Hilbert space-filling curves that weave together at the seams',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseOrder = getParam(options, paramDefs, 'order');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const order = Math.max(
      1,
      Math.min(MAX_ORDER, baseOrder + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );
    const pts = hilbertPoints(order);
    const n = 1 << order;

    // Tile the canvas — granularity already nudged order; tilesPerSide multiplies count.
    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.08;
    const cellX = (tileW - 2 * margin) / Math.max(1, n - 1);
    const cellY = (tileH - 2 * margin) / Math.max(1, n - 1);

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let colorIdx = Math.floor(colorStart) % fgColors.length;
    const segPerColor = Math.max(1, Math.floor(pts.length / Math.max(1, fgColors.length)));

    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        // Alternating mirror so adjacent tiles interlock.
        const flipX = (tx + ty) % 2 === 1;
        const ox = tx * tileW + margin;
        const oy = ty * tileH + margin;
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const gx = flipX ? n - 1 - pts[i][0] : pts[i][0];
          const px = ox + gx * cellX;
          const py = oy + pts[i][1] * cellY;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
          if (i > 0 && i % segPerColor === 0) {
            ctx.stroke();
            colorIdx = (colorIdx + 1) % fgColors.length;
            ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
            ctx.beginPath();
            ctx.moveTo(px, py);
          }
        }
        ctx.stroke();
      }
    }
  },
};
