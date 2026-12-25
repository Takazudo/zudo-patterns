import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cellSize', label: 'Tile Size', min: 16, max: 80, step: 1, defaultValue: 40 },
  { type: 'toggle', key: 'outline', label: 'Outline', defaultValue: 1 },
  granularityParam(),
  colorOffsetParam(),
];

/**
 * Rhombille tiling — the classic "tumbling blocks" / 3D-cube illusion built from
 * 60/120 rhombi. Each hexagonal cell is split into three rhombi (top, left,
 * right faces) so the plane reads as a field of isometric cubes.
 */
// scheme-mode: semantic — bg fill + three cube faces colored from fg pool
export const rhombille: PatternGenerator = {
  name: 'rhombille',
  displayName: 'Rhombille',
  description: 'Tumbling-blocks 3D cube illusion from 60/120 rhombi',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cellSize = getParam(options, paramDefs, 'cellSize');
    const outline = getParam(options, paramDefs, 'outline') === 1;
    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');

    // r = circumradius of the hexagonal cell (pointy-top).
    const r = Math.max(8, cellSize) / granularity;
    const hexW = Math.sqrt(3) * r;
    const rowStep = r * 1.5;
    const colStep = hexW;

    // Three face colors offset along the shuffled fg pool.
    const top = fgColors[colorOffset % fgColors.length];
    const left = fgColors[(colorOffset + 1) % fgColors.length];
    const right = fgColors[(colorOffset + 2) % fgColors.length];

    ctx.lineWidth = Math.max(0.4, 1 / Math.sqrt(granularity));
    ctx.lineJoin = 'round';

    // Anchor the rhombille (pointy-top hex) lattice about the canvas CENTER — see
    // pattern-spec §"Granularity Root Point". X-pitch (colStep) ≠ Y-pitch (rowStep) →
    // per-axis call. The per-row half-cell X offset is preserved on top of the centered
    // origin (never doubled), keeping the tumbling-blocks tessellation seamless. At
    // granularity=1 the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const rows = Math.ceil(height / rowStep) + 4;
    const cols = Math.ceil(width / colStep) + 4;

    // Hexagon vertices (pointy-top), angle -90 + 60*i.
    const vert = (cx: number, cy: number, i: number): [number, number] => {
      const a = (Math.PI / 3) * i - Math.PI / 2;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    };

    const face = (pts: [number, number][], color: string): void => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    };

    for (let row = -2; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : hexW / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + offsetX + ox;
        const cy = row * rowStep + oy;

        if (cx < -hexW || cx > width + hexW || cy < -r * 2 || cy > height + r * 2) continue;

        // Consume rand() unconditionally for PRNG stability (subtle per-cell shade pick is unused here).
        const _jitter = rand();
        void _jitter;

        // Six hex vertices.
        const v0 = vert(cx, cy, 0); // top
        const v1 = vert(cx, cy, 1); // upper-right
        const v2 = vert(cx, cy, 2); // lower-right
        const v3 = vert(cx, cy, 3); // bottom
        const v4 = vert(cx, cy, 4); // lower-left
        const v5 = vert(cx, cy, 5); // upper-left
        const center: [number, number] = [cx, cy];

        // Top rhombus: top, upper-right, center, upper-left.
        face([v0, v1, center, v5], top);
        // Right rhombus: upper-right, lower-right, bottom, center.
        face([v1, v2, v3, center], right);
        // Left rhombus: center, bottom, lower-left, upper-left.
        face([center, v3, v4, v5], left);
      }
    }
  },
};
