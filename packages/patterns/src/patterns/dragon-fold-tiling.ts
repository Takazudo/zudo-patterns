import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'iterations',
    label: 'Iterations',
    type: 'slider',
    min: 4,
    max: 13,
    step: 1,
    defaultValue: 10,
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
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
  colorOffsetParam({ key: 'colorStart', label: 'Color Start' }),
];

const MAX_ITER = 14;

/**
 * Build the Heighway dragon turn sequence (L/R folds) then walk it into a
 * polyline of unit steps. Bounded to MAX_ITER so the point count never explodes.
 */
function dragonPoints(iterations: number): Array<[number, number]> {
  // Turn sequence via the bit trick: the n-th turn is left if (((n & -n) << 1) & n) == 0.
  const total = (1 << iterations) - 1;
  let dir = 0; // 0=+x, 1=+y, 2=-x, 3=-y
  let x = 0;
  let y = 0;
  const pts: Array<[number, number]> = [[0, 0]];
  const dx = [1, 0, -1, 0];
  const dy = [0, 1, 0, -1];
  for (let i = 1; i <= total; i++) {
    x += dx[dir];
    y += dy[dir];
    pts.push([x, y]);
    const turnLeft = (((i & -i) << 1) & i) === 0;
    dir = turnLeft ? (dir + 1) & 3 : (dir + 3) & 3;
  }
  // final step
  x += dx[dir];
  y += dy[dir];
  pts.push([x, y]);
  return pts;
}

// scheme-mode: semantic — bg fill + dragon-fold polyline strokes from fg pool
export const dragonFoldTiling: PatternGenerator = {
  name: 'dragon-fold-tiling',
  displayName: 'Dragon Fold Tiling',
  description: 'Tiled Heighway dragon curves whose self-similar paper folds pack the plane',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseIter = getParam(options, paramDefs, 'iterations');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const iterations = Math.max(
      4,
      Math.min(MAX_ITER, baseIter + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );
    const pts = dragonPoints(iterations);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [px, py] of pts) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.08;
    const sx = (tileW - 2 * margin) / spanX;
    const sy = (tileH - 2 * margin) / spanY;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let colorIdx = Math.floor(colorStart) % fgColors.length;
    const segPerColor = Math.max(1, Math.floor(pts.length / Math.max(1, fgColors.length)));

    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const ox = tx * tileW + margin;
        const oy = ty * tileH + margin;
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const px = ox + (pts[i][0] - minX) * sx;
          const py = oy + (pts[i][1] - minY) * sy;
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
