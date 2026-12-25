import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ribbonCount',
    label: 'Ribbon Count',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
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
 * Ribbon Tangle — Broad glossy ribbons sweeping across the canvas and threading
 * over and under one another, a loose tangle of overlapping bands with shaded folds.
 */
// scheme-mode: semantic
export const ribbonTangle: PatternGenerator = {
  name: 'ribbon-tangle',
  displayName: 'Flowing Ribbon Tangle',
  description: 'Broad glossy ribbons sweeping across the canvas and threading over and under one another, a loose tangle of overlapping bands with shaded folds.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const ribbonCount = Math.round(getParam(options, paramDefs, 'ribbonCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Ribbon width scales with granularity
    const ribbonWidth = (Math.min(width, height) * 0.18) * granularity;

    // Build ribbon definitions
    type Ribbon = {
      pts: [number, number][];
      color: string;
      width: number;
    };
    const ribbons: Ribbon[] = [];

    for (let i = 0; i < ribbonCount; i++) {
      const color = fgColors[i % fgColors.length];
      // Random start/end edge
      const angle = rand() * Math.PI * 2;
      const cx = width * (0.2 + rand() * 0.6);
      const cy = height * (0.2 + rand() * 0.6);
      const len = Math.sqrt(width * width + height * height) * (0.6 + rand() * 0.5);
      // Control points for a cubic bezier ribbon spine
      const startX = cx - Math.cos(angle) * len * 0.5;
      const startY = cy - Math.sin(angle) * len * 0.5;
      const endX = cx + Math.cos(angle) * len * 0.5;
      const endY = cy + Math.sin(angle) * len * 0.5;
      // Random perpendicular sway
      const sway1 = (rand() - 0.5) * Math.min(width, height) * 0.5;
      const sway2 = (rand() - 0.5) * Math.min(width, height) * 0.5;
      const perp = angle + Math.PI / 2;
      const cp1x = startX + (endX - startX) * 0.33 + Math.cos(perp) * sway1;
      const cp1y = startY + (endY - startY) * 0.33 + Math.sin(perp) * sway1;
      const cp2x = startX + (endX - startX) * 0.66 + Math.cos(perp) * sway2;
      const cp2y = startY + (endY - startY) * 0.66 + Math.sin(perp) * sway2;

      // Sample cubic bezier points
      const pts: [number, number][] = [];
      const steps = 40;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const mt = 1 - t;
        const x =
          mt * mt * mt * startX +
          3 * mt * mt * t * cp1x +
          3 * mt * t * t * cp2x +
          t * t * t * endX;
        const y =
          mt * mt * mt * startY +
          3 * mt * mt * t * cp1y +
          3 * mt * t * t * cp2y +
          t * t * t * endY;
        pts.push([x, y]);
      }

      ribbons.push({ pts, color, width: ribbonWidth * (0.7 + rand() * 0.6) });
    }

    // Draw ribbons back to front — draw each ribbon as a thick stroke path
    for (let ri = 0; ri < ribbons.length; ri++) {
      const { pts, color, width: rw } = ribbons[ri];

      // Draw ribbon body (wide)
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let pi = 1; pi < pts.length; pi++) {
        ctx.lineTo(pts[pi][0], pts[pi][1]);
      }
      ctx.strokeStyle = color;
      ctx.lineWidth = rw;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Edge highlight (lighter)
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let pi = 1; pi < pts.length; pi++) {
        ctx.lineTo(pts[pi][0], pts[pi][1]);
      }
      ctx.strokeStyle = withAlpha(lighten(color, 0.4), 0.5);
      ctx.lineWidth = rw * 0.2;
      ctx.stroke();

      // Edge shadow (darker)
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let pi = 1; pi < pts.length; pi++) {
        ctx.lineTo(pts[pi][0], pts[pi][1]);
      }
      ctx.strokeStyle = withAlpha(darken(color, 0.5), 0.4);
      ctx.lineWidth = rw * 0.15;
      ctx.stroke();
    }
  },
};
