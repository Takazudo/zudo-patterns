import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size',
    type: 'slider',
    min: 30,
    max: 130,
    step: 1,
    defaultValue: 64,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales motif size.
  granularityParam(),
  {
    key: 'points',
    label: 'Star Points',
    type: 'slider',
    min: 4,
    max: 8,
    step: 1,
    defaultValue: 8,
  },
  {
    // Controls how deeply the star inner radius cuts — 0.2 = needle-thin star,
    // 0.7 = nearly a regular polygon. Dimensionless ratio rInner/rOuter.
    key: 'inlayDepth',
    label: 'Inlay Depth',
    type: 'slider',
    min: 0.2,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  // seedRandomize: true — rotates fg palette start position per seed
  colorOffsetParam(),
];

/**
 * Marble Inlay — geometric marble intarsia: a repeating tile of a central inlaid
 * star/diamond medallion framed by corner triangles, in the flat geometric style
 * of pietra-dura marble inlay floors.
 */
// scheme-mode: semantic — bg frame + inlay star/diamond/corner colors from fg pool
export const marbleInlay: PatternGenerator = {
  name: 'marble-inlay',
  displayName: 'Marble Inlay',
  description: 'Geometric stars and diamonds fitted together from polished marble pieces, like a stone-inlay floor or tabletop',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const points = Math.max(4, Math.round(getParam(options, paramDefs, 'points')));
    const inlayDepth = getParam(options, paramDefs, 'inlayDepth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = tileSize * granularity;
    ctx.fillStyle = darken(bg, 0.2);
    ctx.fillRect(0, 0, width, height);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cell + ox;
        const y = row * cell + oy;
        const cx = x + cell / 2;
        const cy = y + cell / 2;
        // Color rotation seed per tile (unconditional rand).
        const rot = Math.floor(rand() * fgColors.length);

        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;

        const frame = fgColors[(rot + colorOffset) % fgColors.length];
        const corner = fgColors[(rot + colorOffset + 1) % fgColors.length];
        const star = fgColors[(rot + colorOffset + 2) % fgColors.length];
        const diamond = fgColors[(rot + colorOffset + 3) % fgColors.length];

        // Field square
        ctx.fillStyle = frame;
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);

        // Corner triangles
        const t = cell * 0.32;
        ctx.fillStyle = corner;
        const corners = [
          [x, y, x + t, y, x, y + t],
          [x + cell, y, x + cell - t, y, x + cell, y + t],
          [x + cell, y + cell, x + cell - t, y + cell, x + cell, y + cell - t],
          [x, y + cell, x + t, y + cell, x, y + cell - t],
        ];
        for (const [ax, ay, bx, by, dx, dy] of corners) {
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.lineTo(dx, dy);
          ctx.closePath();
          ctx.fill();
        }

        // Central inlaid star medallion
        const rOuter = cell * 0.36;
        const rInner = rOuter * inlayDepth;
        ctx.beginPath();
        for (let p = 0; p < points * 2; p++) {
          const r = p % 2 === 0 ? rOuter : rInner;
          const ang = (p / (points * 2)) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (p === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = star;
        ctx.fill();
        ctx.strokeStyle = withAlpha(lighten(star, 0.4), 0.5);
        ctx.lineWidth = 0.75;
        ctx.stroke();

        // Inner diamond accent
        const d = rInner * 1.1;
        ctx.beginPath();
        ctx.moveTo(cx, cy - d);
        ctx.lineTo(cx + d, cy);
        ctx.lineTo(cx, cy + d);
        ctx.lineTo(cx - d, cy);
        ctx.closePath();
        ctx.fillStyle = diamond;
        ctx.fill();
      }
    }
  },
};
