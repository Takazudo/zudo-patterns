import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size',
    type: 'slider',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
  // colorBias: probability threshold for edge value 0 vs 1 (formerly hardcoded 0.5). (pgen#2462)
  { type: 'slider', key: 'colorBias', label: 'Color Bias', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5, advanced: true },
  // colorOffset: starting position in shuffled fg palette pool (palette-pair select). (pgen#2462)
  { type: 'select', key: 'colorOffset', label: 'Color Rotation', options: [{ value: 0, label: '0' }, { value: 1, label: '1' }, { value: 2, label: '2' }, { value: 3, label: '3' }, { value: 4, label: '4' }, { value: 5, label: '5' }, { value: 6, label: '6' }], defaultValue: 0, advanced: true },
];

/**
 * Edge-colored Wang tiles placed scanline order. Each tile's left edge must
 * match the right edge of its left neighbour and its top edge the bottom edge
 * of the tile above. Each tile draws two quarter-arcs connecting the midpoints
 * of like-colored edges, so the colored motifs flow seamlessly across the
 * matched seams (an edge-matched Truchet variant with 2 edge colors).
 */
// scheme-mode: semantic — bg + arc strokes from fg pool, one color per edge value
export const wangTiles: PatternGenerator = {
  name: 'wang-tiles',
  displayName: 'Wang Tiles',
  description: 'Colored tiles laid so their arc markings line up perfectly across every edge, forming continuous curving paths with no visible seams',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    // Granularity replaces zoom: higher → smaller tiles (more of them).
    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = Math.max(4, getParam(options, paramDefs, 'tileSize') / granularity);
    const lineWidth = Math.max(0.5, getParam(options, paramDefs, 'lineWidth') / granularity);

    const cols = Math.ceil(width / tileSize) + 3;
    const rows = Math.ceil(height / tileSize) + 3;

    // Two edge colors keyed to indices 0 and 1 of the (shuffled) fg pool.
    // colorOffset shifts the starting index in the pool (seedRandomized select). (pgen#2462)
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const shuffled = shuffleArray(fgColors, rand);
    const edgeColor = (e: number): string => shuffled[(e + colorOffset) % shuffled.length];

    // colorBias: probability for edge value 0 (formerly hardcoded 0.5). (pgen#2462)
    const colorBias = getParam(options, paramDefs, 'colorBias');

    // verticalEdges[r][c] = color of the vertical edge to the LEFT of cell (r,c).
    // horizontalEdges[r][c] = color of the horizontal edge ABOVE cell (r,c).
    // Array uses [r+1][c+1] offsets so the draw loop can start from r=-1, c=-1.
    const verticalEdges: number[][] = [];
    const horizontalEdges: number[][] = [];
    for (let r = 0; r <= rows; r++) {
      verticalEdges[r] = [];
      horizontalEdges[r] = [];
      for (let c = 0; c <= cols; c++) {
        // Draw a rand() unconditionally then branch on the value (determinism).
        verticalEdges[r][c] = rand() < colorBias ? 0 : 1;
        horizontalEdges[r][c] = rand() < colorBias ? 0 : 1;
      }
    }

    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    for (let r = -1; r < rows - 1; r++) {
      for (let c = -1; c < cols - 1; c++) {
        const x = c * tileSize + ox;
        const y = r * tileSize + oy;
        const h = tileSize / 2;

        // Edges of this tile (shared with neighbours by construction).
        // Use (r+1)/(c+1) to offset into the pre-generated edge arrays.
        const left = verticalEdges[r + 1][c + 1];
        const right = verticalEdges[r + 1][c + 2];
        const top = horizontalEdges[r + 1][c + 1];
        const bottom = horizontalEdges[r + 2][c + 1];

        // Midpoints of each edge.
        const mLeft = { x, y: y + h };
        const mRight = { x: x + tileSize, y: y + h };
        const mTop = { x: x + h, y };
        const mBottom = { x: x + h, y: y + tileSize };
        const center = { x: x + h, y: y + h };

        // Connect like-colored edges with quarter-arcs through the centre so
        // colored paths continue across tile boundaries.
        const drawArc = (
          a: { x: number; y: number },
          b: { x: number; y: number },
          color: number,
        ): void => {
          ctx.strokeStyle = edgeColor(color);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.quadraticCurveTo(center.x, center.y, b.x, b.y);
          ctx.stroke();
        };

        // Pair edges by color value: connect the two color-0 edges and the two
        // color-1 edges. With 4 edges of 2 values there are always two pairs.
        const edges: { mid: { x: number; y: number }; color: number }[] = [
          { mid: mLeft, color: left },
          { mid: mTop, color: top },
          { mid: mRight, color: right },
          { mid: mBottom, color: bottom },
        ];
        const zeros = edges.filter((e) => e.color === 0).map((e) => e.mid);
        const ones = edges.filter((e) => e.color === 1).map((e) => e.mid);

        for (let i = 0; i + 1 < zeros.length; i += 2) {
          drawArc(zeros[i], zeros[i + 1], 0);
        }
        for (let i = 0; i + 1 < ones.length; i += 2) {
          drawArc(ones[i], ones[i + 1], 1);
        }
      }
    }
  },
};
