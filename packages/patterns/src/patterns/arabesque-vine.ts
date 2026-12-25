import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Vine Granularity' }),
  {
    key: 'scrollDepth',
    label: 'Scroll Depth',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.38,
  },
  {
    key: 'leafSize',
    label: 'Leaf Size',
    type: 'slider',
    min: 0.05,
    max: 0.22,
    step: 0.01,
    defaultValue: 0.12,
    advanced: true,
  },
];

/**
 * Arabesque Vine — scrolling symmetric arabesque vine lattice.
 * Each cell draws a mirror-symmetric pair of scrolling tendrils with terminal
 * leaf buds, tiled so adjacent cells connect into a continuous foliate lattice.
 */
// scheme-mode: semantic — bg + vine/leaf colors from fg pool
export const arabesqueVine: PatternGenerator = {
  name: 'arabesque-vine',
  displayName: 'Arabesque Vine',
  description: 'Scrolling symmetric arabesque vine lattice with foliate scrolls and leaf buds',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollDepth = getParam(options, paramDefs, 'scrollDepth');
    const leafSizeFactor = getParam(options, paramDefs, 'leafSize');

    const cell = Math.max(width, height) / 6 / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const vine = fgColors[colorIdx % fgColors.length];
        const leaf = fgColors[(colorIdx + 2) % fgColors.length];

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const r = cell * 0.5;
        const depth = r * scrollDepth;
        const leafR = cell * leafSizeFactor;

        ctx.strokeStyle = vine;
        ctx.lineWidth = Math.max(1, cell * 0.04);

        // Four mirror-symmetric scrolling tendrils toward each diagonal corner.
        for (let q = 0; q < 4; q++) {
          const dir = (Math.PI / 2) * q + Math.PI / 4;
          const dx = Math.cos(dir);
          const dy = Math.sin(dir);
          // Perpendicular for the scroll bow.
          const px = -dy;
          const py = dx;

          const ex = cx + dx * r;
          const ey = cy + dy * r;
          const mx = cx + dx * r * 0.55 + px * depth;
          const my = cy + dy * r * 0.55 + py * depth;

          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.quadraticCurveTo(mx, my, ex, ey);
          ctx.stroke();

          // Terminal leaf bud.
          ctx.beginPath();
          ctx.ellipse(
            ex - dx * leafR,
            ey - dy * leafR,
            leafR,
            leafR * 0.6,
            dir,
            0,
            Math.PI * 2,
          );
          ctx.fillStyle = withAlpha(leaf, 0.9);
          ctx.fill();
        }

        // Central rosette node.
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.08, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(lighten(vine, 0.3), 0.95);
        ctx.fill();
      }
    }
  },
};
