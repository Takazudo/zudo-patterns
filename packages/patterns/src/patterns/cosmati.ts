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
    min: 36,
    max: 150,
    step: 1,
    defaultValue: 72,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales tile size.
  granularityParam(),
  {
    key: 'bands',
    label: 'Band Count',
    type: 'slider',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  {
    // Number of triangle tesserae along each edge of the outer square border.
    key: 'triCount',
    label: 'Border Triangles',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // seedRandomize: true — rotates fg palette start position per seed
  colorOffsetParam(),
];

/**
 * Cosmati — Cosmatesque concentric mosaic: each tile is a set of nested
 * concentric squares whose ring bands are filled with alternating colors and a
 * border of small triangle tesserae, evoking medieval Cosmati guilloche inlay.
 */
// scheme-mode: semantic — bg + concentric band & triangle colors from fg pool
export const cosmati: PatternGenerator = {
  name: 'cosmati',
  displayName: 'Cosmati',
  description: 'Cosmatesque concentric square-and-triangle mosaic bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileSize = getParam(options, paramDefs, 'tileSize');
    const bands = Math.max(2, Math.round(getParam(options, paramDefs, 'bands')));
    const triCount = Math.max(3, Math.round(getParam(options, paramDefs, 'triCount')));
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = tileSize * granularity;
    ctx.fillStyle = darken(bg, 0.25);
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

        const half = cell * 0.46;

        // Concentric square bands, outer to inner.
        for (let b = 0; b < bands; b++) {
          const r = half * (1 - b / bands);
          const color = fgColors[(rot + colorOffset + b) % fgColors.length];
          ctx.fillStyle = b % 2 === 0 ? color : lighten(color, 0.18);
          ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
        }

        // Central pinpoint square accent.
        const cr = half / bands * 0.6;
        ctx.fillStyle = fgColors[(rot + colorOffset + bands) % fgColors.length];
        ctx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);

        // Triangle tesserae border around the outer band edge.
        const triColor = fgColors[(rot + colorOffset + 1) % fgColors.length];
        ctx.fillStyle = triColor;
        const span = half * 2;
        const triW = span / triCount;
        for (let s = 0; s < triCount; s++) {
          const tx = cx - half + s * triW;
          // top edge
          ctx.beginPath();
          ctx.moveTo(tx, cy - half);
          ctx.lineTo(tx + triW, cy - half);
          ctx.lineTo(tx + triW / 2, cy - half + triW * 0.7);
          ctx.closePath();
          ctx.fill();
          // bottom edge
          ctx.beginPath();
          ctx.moveTo(tx, cy + half);
          ctx.lineTo(tx + triW, cy + half);
          ctx.lineTo(tx + triW / 2, cy + half - triW * 0.7);
          ctx.closePath();
          ctx.fill();
        }

        // Thin outer frame for separation.
        ctx.strokeStyle = withAlpha(darken(bg, 0.5), 0.6);
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);
      }
    }
  },
};
