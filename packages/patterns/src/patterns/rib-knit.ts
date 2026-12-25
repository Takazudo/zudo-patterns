import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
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
  {
    type: 'slider',
    key: 'ribWidth',
    label: 'Rib Width',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 2,
  },
];

/**
 * Ribbing Columns — knit-purl 1x1 or 2x2 vertical ribbing.
 * Raised knit wales alternate with recessed purl gutters like sweater cuffs.
 */
// scheme-mode: minimal-2
export const ribKnit: PatternGenerator = {
  name: 'rib-knit',
  displayName: 'Ribbing Columns',
  description: 'Knit-purl ribbing in vertical columns, raised knit wales alternating with sunken purl gutters to give the stretchy cuff texture of a sweater hem.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ribWidth = Math.round(getParam(options, paramDefs, 'ribWidth'));

    const stitchW = Math.max(3, Math.round((width / 24) / granularity));
    const stitchH = Math.max(3, Math.round(stitchW * 1.2));
    const ribPx = ribWidth * stitchW; // width of one knit or purl section

    const fg = fgColors[0];
    const fgRaised = lighten(fg, 0.15);
    const fgRecessed = darken(fg, 0.9);
    const fgEdge = darken(fg, 0.7);

    const rows = Math.ceil(height / stitchH) + 4;
    const cols = Math.ceil(width / (ribPx * 2)) + 4;

    const { ox } = centeredGridOrigin(width, height, ribPx * 2);

    for (let col = -2; col < cols; col++) {
      const knitX = col * ribPx * 2 + ox;
      const purlX = knitX + ribPx;

      // Knit column (raised)
      if (knitX > width + ribPx) continue;
      if (knitX + ribPx > -ribPx) {
        ctx.fillStyle = fgRaised;
        ctx.fillRect(knitX, 0, ribPx, height);

        // Edge shadow on right side of knit column
        ctx.strokeStyle = fgEdge;
        ctx.lineWidth = Math.max(1, stitchW * 0.2);
        ctx.beginPath();
        ctx.moveTo(knitX + ribPx - 1, 0);
        ctx.lineTo(knitX + ribPx - 1, height);
        ctx.stroke();

        // Highlight on left edge
        ctx.strokeStyle = lighten(fg, 0.3);
        ctx.lineWidth = Math.max(1, stitchW * 0.15);
        ctx.beginPath();
        ctx.moveTo(knitX + 1, 0);
        ctx.lineTo(knitX + 1, height);
        ctx.stroke();
      }

      // Purl column (recessed)
      if (purlX + ribPx > -ribPx && purlX < width + ribPx) {
        ctx.fillStyle = fgRecessed;
        ctx.fillRect(purlX, 0, ribPx, height);

        // Purl bump dots along the center of the purl column
        const purlCx = purlX + ribPx / 2;
        ctx.fillStyle = darken(fg, 0.85);
        for (let row = -2; row < rows; row++) {
          const cy = row * stitchH + stitchH / 2;
          if (cy < -stitchH || cy > height + stitchH) continue;
          const br = Math.max(1.5, stitchW * 0.25);
          ctx.beginPath();
          ctx.arc(purlCx, cy, br, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Subtle horizontal stitch row lines
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.5;
    ctx.globalAlpha = 0.2;
    for (let row = -2; row < rows; row++) {
      const y = row * stitchH;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
