import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'depth',
    label: 'Depth',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 5,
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

const MAX_DEPTH = 9;

/**
 * Sierpinski arrowhead curve via L-system on {A,B}, both drawing forward,
 * 60° turns:  A -> B-A-B   B -> A+B+A  (order swaps the curve's chirality
 * per recursion). Produces the Sierpinski triangle as a single continuous line.
 */
function arrowheadPoints(depth: number): Array<[number, number]> {
  let s = 'A';
  for (let i = 0; i < depth; i++) {
    let next = '';
    for (const c of s) {
      if (c === 'A') next += 'B-A-B';
      else if (c === 'B') next += 'A+B+A';
      else next += c;
    }
    s = next;
  }
  const pts: Array<[number, number]> = [[0, 0]];
  let x = 0;
  let y = 0;
  // Even depth starts heading along +x; odd depth tilts 60° to keep it upright.
  let angle = depth % 2 === 0 ? 0 : Math.PI / 3;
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

// scheme-mode: semantic — bg fill + arrowhead polyline strokes from fg pool
export const sierpinskiArrowheadBands: PatternGenerator = {
  name: 'sierpinski-arrowhead-bands',
  displayName: 'Sierpinski Arrowhead Bands',
  description: 'Tiled Sierpinski arrowhead curves — one continuous line tracing the famous triangle, banded in color',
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
    const pts = arrowheadPoints(depth);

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
    const spanX = Math.max(0.0001, maxX - minX);
    const spanY = Math.max(0.0001, maxY - minY);

    const tileW = width / tilesPerSide;
    const tileH = height / tilesPerSide;
    const margin = Math.min(tileW, tileH) * 0.08;
    const scale = Math.min((tileW - 2 * margin) / spanX, (tileH - 2 * margin) / spanY);
    const fitW = spanX * scale;
    const fitH = spanY * scale;

    ctx.lineWidth = Math.max(0.5, lineWidth / Math.sqrt(granularity));
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    let colorIdx = Math.floor(colorStart) % fgColors.length;
    const segPerColor = Math.max(1, Math.floor(pts.length / Math.max(1, fgColors.length)));

    for (let ty = 0; ty < tilesPerSide; ty++) {
      for (let tx = 0; tx < tilesPerSide; tx++) {
        const ox = tx * tileW + (tileW - fitW) / 2;
        const oy = ty * tileH + (tileH - fitH) / 2;
        colorIdx = (colorIdx + 1) % fgColors.length;
        ctx.strokeStyle = fgColors[colorIdx % fgColors.length];
        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
          const px = ox + (pts[i][0] - minX) * scale;
          const py = oy + (pts[i][1] - minY) * scale;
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
