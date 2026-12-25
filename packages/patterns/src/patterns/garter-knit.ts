import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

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
 * Garter Ridge Knit — alternating knit and purl row textures.
 * Odd rows show raised ridges (purl bumps), even rows show flat knit.
 */
// scheme-mode: minimal-2
export const garterKnit: PatternGenerator = {
  name: 'garter-knit',
  displayName: 'Garter Ridge Knit',
  description: 'Garter-stitch fabric of alternating knit and purl rows, raised horizontal ridges and recessed furrows giving a bumpy, springy hand-knit texture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');

    const rowH = Math.max(4, Math.round((height / 20) / granularity));
    const stitchW = Math.max(4, Math.round(rowH * 1.3));

    const fg = fgColors[0];
    const fgRidge = lighten(fg, 0.2);
    const fgShadow = darken(fg, 0.8);
    const fgMid = fg;

    const rows = Math.ceil(height / rowH) + 4;
    const cols = Math.ceil(width / stitchW) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * rowH;
      if (y > height + rowH) continue;

      const isPurl = row % 2 === 0;

      if (isPurl) {
        // Purl row: raised horizontal ridge drawn as an arc or oval bump per stitch
        for (let col = -2; col < cols; col++) {
          const x = col * stitchW;
          if (x > width + stitchW) continue;

          const cx = x + stitchW / 2;
          const cy = y + rowH / 2;
          const rx = stitchW * 0.45;
          const ry = rowH * 0.35;

          // Bump fill
          ctx.fillStyle = fgRidge;
          ctx.beginPath();
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          ctx.fill();

          // Bottom shadow arc
          ctx.strokeStyle = fgShadow;
          ctx.lineWidth = Math.max(1, rowH * 0.15);
          ctx.beginPath();
          ctx.ellipse(cx, cy + ry * 0.3, rx * 0.8, ry * 0.5, 0, 0, Math.PI);
          ctx.stroke();
        }
      } else {
        // Knit row: flat band with subtle horizontal groove
        ctx.fillStyle = fgMid;
        ctx.fillRect(0, y, width, rowH);

        // Groove line in center of knit row
        ctx.strokeStyle = fgShadow;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, y + rowH * 0.5);
        ctx.lineTo(width, y + rowH * 0.5);
        ctx.stroke();
      }
    }
  },
};
