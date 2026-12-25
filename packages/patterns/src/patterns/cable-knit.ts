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
  {
    type: 'slider',
    key: 'cableWidth',
    label: 'Cable Width',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
];

/**
 * Cable Knit Braid — Aran cable panels with crossing stitch columns.
 * Sine-phase crossings simulate the over/under rope twist of cable knitting.
 */
// scheme-mode: minimal-2
export const cableKnit: PatternGenerator = {
  name: 'cable-knit',
  displayName: 'Cable Knit Braid',
  description: 'Aran cable panels where columns of stitches cross over one another in a rope twist, raised plaited ridges running vertically between fields of plain knit.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cableWidthParam = Math.round(getParam(options, paramDefs, 'cableWidth'));

    const stitchSize = Math.max(3, Math.round((Math.min(width, height) / 24) / granularity));
    const cableW = cableWidthParam * stitchSize;  // cable panel width in pixels
    const plainW = Math.max(stitchSize * 2, stitchSize * 2); // plain knit ribbing between cables
    const panelW = cableW + plainW;

    const fg = fgColors[0];
    const fgLight = lighten(fg, 0.2);
    const fgDark = darken(fg, 0.8);
    const fgPlain = darken(fg, 0.95);

    const rows = Math.ceil(height / stitchSize) + 4;
    const cols = Math.ceil(width / panelW) + 4;

    // Draw background plain knit
    ctx.fillStyle = fgPlain;
    ctx.fillRect(0, 0, width, height);

    // Draw cable panels
    for (let col = -2; col < cols; col++) {
      const panelX = col * panelW;
      const cableX = panelX + plainW / 2;

      if (cableX + cableW < -cableW || cableX > width + cableW) continue;

      for (let row = -2; row < rows; row++) {
        const y = row * stitchSize;
        if (y > height + stitchSize) continue;

        // The crossing cycle: cable crosses every cableWidthParam rows
        const crossCycle = cableWidthParam * 2 * stitchSize;
        const phase = ((y % crossCycle) + crossCycle) % crossCycle;
        const crossFrac = phase / crossCycle;

        // Two strands crossing: A goes left-to-right across, B right-to-left
        const halfW = cableW / 2;
        const strandOffset = Math.sin(crossFrac * Math.PI * 2) * halfW * 0.4;
        const strandA_x = cableX + halfW * 0.25 + strandOffset;
        const strandB_x = cableX + halfW * 0.75 - strandOffset;

        const strandW = Math.max(2, stitchSize * 0.8);

        // Back strand (B) — draw first (darker)
        ctx.fillStyle = fgDark;
        ctx.fillRect(strandB_x - strandW / 2, y, strandW, stitchSize + 1);

        // Front strand (A) — draw second at crossing point (lighter)
        const aOnTop = crossFrac < 0.5;
        ctx.fillStyle = aOnTop ? fgLight : fgDark;
        ctx.fillRect(strandA_x - strandW / 2, y, strandW, stitchSize + 1);

        // Highlight edge of front strand
        ctx.strokeStyle = fgLight;
        ctx.lineWidth = 1;
        if (aOnTop) {
          ctx.beginPath();
          ctx.moveTo(strandA_x - strandW / 2, y);
          ctx.lineTo(strandA_x - strandW / 2, y + stitchSize);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.moveTo(strandB_x - strandW / 2, y);
          ctx.lineTo(strandB_x - strandW / 2, y + stitchSize);
          ctx.stroke();
        }
      }
    }

    // Plain knit V-groove lines between cable panels
    ctx.strokeStyle = bg;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.3;
    for (let row = -2; row < rows; row++) {
      const y = row * stitchSize;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  },
};
