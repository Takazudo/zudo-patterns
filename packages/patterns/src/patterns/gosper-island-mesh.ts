import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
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

const MAX_DEPTH = 5;

/**
 * Gosper (flowsnake) curve via L-system on alphabet {A,B} with 60° turns:
 *   A -> A-B--B+A++AA+B-   B -> +A-BB--B-A++A+B
 * Both A and B draw a unit forward; +/- rotate by ±60°.
 */
function gosperPoints(depth: number): Array<[number, number]> {
  let s = 'A';
  for (let i = 0; i < depth; i++) {
    let next = '';
    for (const c of s) {
      if (c === 'A') next += 'A-B--B+A++AA+B-';
      else if (c === 'B') next += '+A-BB--B-A++A+B';
      else next += c;
    }
    s = next;
  }
  const pts: Array<[number, number]> = [[0, 0]];
  let x = 0;
  let y = 0;
  let angle = 0;
  const turn = Math.PI / 3;
  for (const c of s) {
    if (c === 'A' || c === 'B') {
      x += Math.cos(angle);
      y += Math.sin(angle);
      pts.push([x, y]);
    } else if (c === '+') {
      angle += turn;
    } else if (c === '-') {
      angle -= turn;
    }
  }
  return pts;
}

// scheme-mode: semantic — bg fill + Gosper island outlines stroked from fg pool
export const gosperIslandMesh: PatternGenerator = {
  name: 'gosper-island-mesh',
  displayName: 'Gosper Island Mesh',
  description: 'A mesh of Gosper flowsnake islands whose jagged hexagonal boundaries tile the plane',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const baseDepth = getParam(options, paramDefs, 'depth');
    const tilesPerSide = Math.max(1, Math.round(getParam(options, paramDefs, 'tilesPerSide')));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorStart = getParam(options, paramDefs, 'colorStart');

    const depth = Math.max(
      1,
      Math.min(MAX_DEPTH, baseDepth + Math.round(Math.log2(Math.max(0.25, granularity)))),
    );
    const pts = gosperPoints(depth);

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
    const margin = Math.min(tileW, tileH) * 0.06;
    const sx = (tileW - 2 * margin) / spanX;
    const sy = (tileH - 2 * margin) / spanY;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let colorIdx = Math.floor(colorStart) % fgColors.length;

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
        }
        ctx.stroke();
      }
    }
  },
};
