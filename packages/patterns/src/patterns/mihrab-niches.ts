import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Niche Granularity' }),
  {
    key: 'pointiness',
    label: 'Arch Pointiness',
    type: 'slider',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    key: 'innerInset',
    label: 'Inner Frame',
    type: 'slider',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
    advanced: true,
  },
];

/**
 * Mihrab Niches — grid of pointed-arch mihrab niche silhouettes.
 * Each cell paints a nested pointed-arch (mihrab) niche with an inner recessed
 * frame, tiled into a wall of prayer-niche silhouettes.
 */
// scheme-mode: semantic — bg + niche colors from fg pool
export const mihrabNiches: PatternGenerator = {
  name: 'mihrab-niches',
  displayName: 'Mihrab Niches',
  description: 'Grid of nested pointed-arch mihrab niche silhouettes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pointiness = getParam(options, paramDefs, 'pointiness');
    const innerInset = getParam(options, paramDefs, 'innerInset');

    const cellW = Math.max(width, height) / 6 / granularity;
    const cellH = cellW * 1.5;
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;
    const { ox } = centeredGridOrigin(width, height, cellW);
    const { oy } = centeredGridOrigin(width, height, cellH);

    // Pointed-arch niche path within a box (x..x+w, top..bottom).
    const nichePath = (x: number, top: number, w: number, h: number) => {
      const cx = x + w / 2;
      const bottom = top + h;
      const springY = top + h * 0.45;
      const r = w / 2;
      const apexY = top - h * (pointiness - 0.5) * 0.6;
      ctx.beginPath();
      ctx.moveTo(x, bottom);
      ctx.lineTo(x, springY);
      // Two arcs meeting at a point (ogee/pointed arch).
      ctx.quadraticCurveTo(x, springY - r * pointiness, cx, apexY);
      ctx.quadraticCurveTo(x + w, springY - r * pointiness, x + w, springY);
      ctx.lineTo(x + w, bottom);
      ctx.closePath();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * cellW + ox;
        const top = row * cellH + oy;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const outer = fgColors[colorIdx % fgColors.length];
        const inner = fgColors[(colorIdx + 1) % fgColors.length];

        if (x < -cellW || x > width + cellW || top < -cellH || top > height + cellH) continue;

        const pad = cellW * 0.08;
        nichePath(x + pad, top + pad, cellW - pad * 2, cellH - pad * 2);
        ctx.fillStyle = outer;
        ctx.fill();
        ctx.strokeStyle = withAlpha(darken(outer, 0.45), 0.5);
        ctx.lineWidth = Math.max(1, cellW * 0.02);
        ctx.stroke();

        // Inner recessed niche frame.
        const ip = cellW * innerInset + pad;
        nichePath(x + ip, top + ip, cellW - ip * 2, cellH - ip * 2);
        ctx.fillStyle = inner;
        ctx.fill();

        // Hanging lamp accent.
        ctx.beginPath();
        ctx.arc(x + cellW / 2, top + cellH * 0.4, cellW * 0.05, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(lighten(inner, 0.5), 0.8);
        ctx.fill();
      }
    }
  },
};
