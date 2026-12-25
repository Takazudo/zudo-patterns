import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Hex Truchet Loops — Hexagonal Truchet tiles routing arcs between their six edges,
 * randomly rotated so the curves knit into a honeycomb tangle of looping connected paths.
 */
// scheme-mode: minimal-2
export const hexTruchet: PatternGenerator = {
  name: 'hex-truchet',
  displayName: 'Hex Truchet Loops',
  description: 'Hexagonal Truchet tiles routing arcs between their six edges, randomly rotated so the curves knit into a honeycomb tangle of looping connected paths.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const hexSize = (Math.min(width, height) / 8) / granularity;

    const lineColor = fgColors[0];
    const lineWidth = Math.max(1, hexSize * 0.08);

    // Hex grid layout (flat-top hexagons)
    const hexW = hexSize * 2;
    const hexH = Math.sqrt(3) * hexSize;
    const colStep = hexW * 0.75;
    const rowStep = hexH;

    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);
    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    // For each hex cell, draw arcs connecting pairs of edge midpoints
    // A hex has 6 edges. The 3 non-adjacent pairs are:
    //   (0,3), (1,4), (2,5) — which gives 3 unique pairings
    // Randomly pick one of 3 rotations (which determines which pairs connect)

    function edgeMidpoint(
      cx: number,
      cy: number,
      size: number,
      edgeIdx: number,
    ): [number, number] {
      // Angle for flat-top hex: edge i midpoint is at angle (i * 60) degrees
      const angle = (edgeIdx * Math.PI) / 3;
      return [
        cx + size * Math.cos(angle),
        cy + size * Math.sin(angle),
      ];
    }

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + ox;
        const cy = row * rowStep + (col % 2 === 0 ? 0 : rowStep / 2) + oy;

        if (
          cx + hexSize < -hexSize || cx - hexSize > width + hexSize ||
          cy + hexSize < -hexSize || cy - hexSize > height + hexSize
        ) continue;

        // Choose rotation (0, 1, or 2) — this selects which 3 pairs of edges to connect
        const rotation = Math.floor(rand() * 3);

        // 3 arcs per tile, each connecting two edge midpoints
        for (let p = 0; p < 3; p++) {
          const e1 = (p + rotation) % 6;
          const e2 = (e1 + 3) % 6; // opposite edge
          const [x1, y1] = edgeMidpoint(cx, cy, hexSize * 0.85, e1);
          const [x2, y2] = edgeMidpoint(cx, cy, hexSize * 0.85, e2);

          // Draw arc as a quadratic bezier through center (approximation of curved arc)
          ctx.beginPath();
          // Curve control point — offset from center
          const cpAngle = ((e1 + e2) / 2 + 1.5) * (Math.PI / 3);
          const cpDist = hexSize * 0.4;
          const cpx = cx + Math.cos(cpAngle) * cpDist;
          const cpy = cy + Math.sin(cpAngle) * cpDist;
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(cpx, cpy, x2, y2);
          ctx.stroke();
        }
      }
    }
  },
};
