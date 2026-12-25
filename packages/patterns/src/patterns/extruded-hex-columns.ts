import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'columns',
    label: 'Hex Columns',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'depth',
    label: 'Extrusion Depth',
    min: 0.2,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  granularityParam(),
];

/**
 * Extruded Hex Columns — a honeycomb of hexagonal prisms standing up out of the
 * plane. Each hex shows its flat top cap plus two side walls (one lit, one in
 * shadow) extruded downward by a variable depth, so the field reads as a forest
 * of raised hexagonal pillars.
 */
// scheme-mode: semantic — bg + per-column color from fg pool, cap + 2 walls shaded
export const extrudedHexColumns: PatternGenerator = {
  name: 'extruded-hex-columns',
  displayName: 'Extruded Hex Columns',
  description: 'Honeycomb of hexagonal prisms with lit top caps and shaded side walls extruded out of the plane',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const columns = getParam(options, paramDefs, 'columns') as number;
    const depthFactor = getParam(options, paramDefs, 'depth') as number;
    const granularity = getParam(options, paramDefs, 'granularity') as number;

    // flat-top hexagon geometry
    const r = Math.max(width, height) / columns / 2 / granularity;
    const hexW = r * 2;
    const hexH = Math.sqrt(3) * r;
    const colStep = r * 1.5;
    const depth = r * depthFactor;

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / hexH) + 4;

    // Top cap vertices (flat-top hex) relative to center.
    const cap: [number, number][] = [
      [-r, 0],
      [-r / 2, -hexH / 2],
      [r / 2, -hexH / 2],
      [r, 0],
      [r / 2, hexH / 2],
      [-r / 2, hexH / 2],
    ];

    const path = (cx: number, cy: number, pts: [number, number][]): void => {
      ctx.beginPath();
      ctx.moveTo(cx + pts[0][0], cy + pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(cx + pts[i][0], cy + pts[i][1]);
      ctx.closePath();
      ctx.fill();
    };

    // Paint top→bottom so lower prisms' walls overlap upper caps correctly.
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep;
        const cy = row * hexH + (col % 2 === 0 ? 0 : hexH / 2);
        const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

        if (cx < -hexW || cx > width + hexW || cy < -hexH || cy > height + hexH * 2) continue;

        // right wall (lit) — between cap verts 3,4 extruded down
        ctx.fillStyle = darken(base, 0.7);
        path(cx, cy, [
          cap[3],
          cap[4],
          [cap[4][0], cap[4][1] + depth],
          [cap[3][0], cap[3][1] + depth],
        ]);

        // bottom wall (shadow) — between cap verts 4,5
        ctx.fillStyle = darken(base, 0.48);
        path(cx, cy, [
          cap[4],
          cap[5],
          [cap[5][0], cap[5][1] + depth],
          [cap[4][0], cap[4][1] + depth],
        ]);

        // left wall (shadow) — between cap verts 5,0
        ctx.fillStyle = darken(base, 0.55);
        path(cx, cy, [
          cap[5],
          cap[0],
          [cap[0][0], cap[0][1] + depth],
          [cap[5][0], cap[5][1] + depth],
        ]);

        // top cap (lit)
        ctx.fillStyle = lighten(base, 0.18);
        path(cx, cy, cap);
      }
    }
  },
};
