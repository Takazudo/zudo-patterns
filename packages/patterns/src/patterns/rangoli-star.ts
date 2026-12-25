import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'gridSize',
    label: 'Grid Size',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'points',
    label: 'Star Points',
    type: 'slider',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'rings',
    label: 'Rings',
    type: 'slider',
    min: 2,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Rangoli star — concentric star-burst medallions arranged in a grid. Each
 * medallion is built from several nested star polygons (alternating colors,
 * rotated per ring) plus a central dot, echoing chalk/flour rangoli art.
 */
// scheme-mode: semantic — bg + concentric star ring colors from fg pool
export const rangoliStar: PatternGenerator = {
  name: 'rangoli-star',
  displayName: 'Rangoli Star',
  description: 'Concentric rangoli star-burst medallions arranged in a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridSize = Math.max(1, Math.round(getParam(options, paramDefs, 'gridSize')));
    const points = Math.max(3, Math.round(getParam(options, paramDefs, 'points')));
    const rings = Math.max(1, Math.round(getParam(options, paramDefs, 'rings')));

    const cell = Math.max(width, height) / gridSize / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const star = (cx: number, cy: number, outer: number, inner: number, rot: number): void => {
      ctx.beginPath();
      for (let i = 0; i < points * 2; i++) {
        const rad = i % 2 === 0 ? outer : inner;
        const a = (Math.PI / points) * i + rot;
        const px = cx + Math.cos(a) * rad;
        const py = cy + Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const base = Math.floor(rand() * fgColors.length);
        const maxR = cell * 0.48;

        // Draw rings outermost-first (painter's order).
        for (let k = 0; k < rings; k++) {
          const t = 1 - k / rings;
          const outer = maxR * t;
          const inner = outer * 0.46;
          ctx.fillStyle = fgColors[(base + k) % fgColors.length];
          star(cx, cy, outer, inner, (k * Math.PI) / points);
        }
        // center dot
        ctx.fillStyle = fgColors[(base + rings) % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.12, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
