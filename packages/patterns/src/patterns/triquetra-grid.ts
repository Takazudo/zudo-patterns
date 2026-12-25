import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Tile Size (Granularity)' }),
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.05,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.1,
  },
  {
    key: 'overlap',
    label: 'Arc Overlap',
    type: 'slider',
    min: 0.3,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.5,
  },
];

/**
 * Triquetra Grid — interlaced trinity-knot motifs in a square grid.
 * Each tile draws three overlapping circular arcs forming a triquetra,
 * with an over-under woven look produced by drawing background gaps.
 */
// scheme-mode: semantic — bg + triquetra strands from fg pool
export const triquetraGrid: PatternGenerator = {
  name: 'triquetra-grid',
  displayName: 'Triquetra Grid',
  description: 'Interlaced Celtic trinity knots arranged in a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');
    const overlap = getParam(options, paramDefs, 'overlap');

    const tileSize = (Math.max(width, height) / 5) / granularity;
    const radius = tileSize * overlap;
    const strandWidth = Math.max(1, tileSize * strandFactor);

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, tileSize);

    ctx.lineCap = 'round';

    // Three lobe centres of a triquetra (equilateral arrangement around centre)
    const lobeDist = tileSize * 0.26;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tileSize + tileSize / 2 + ox;
        const cy = row * tileSize + tileSize / 2 + oy;
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -tileSize || cx > width + tileSize || cy < -tileSize || cy > height + tileSize) continue;

        const color = fgColors[wrapIndex(colorBase, fgColors.length)];

        // Draw each of the three arcs; for woven look draw bg gap first then strand
        for (let pass = 0; pass < 2; pass++) {
          for (let i = 0; i < 3; i++) {
            const ang = (-Math.PI / 2) + (i * 2 * Math.PI) / 3;
            const lx = cx + Math.cos(ang) * lobeDist;
            const ly = cy + Math.sin(ang) * lobeDist;
            ctx.beginPath();
            ctx.arc(lx, ly, radius, 0, Math.PI * 2);
            if (pass === 0) {
              ctx.strokeStyle = bg;
              ctx.lineWidth = strandWidth + Math.max(2, strandWidth * 0.6);
            } else {
              ctx.strokeStyle = i % 2 === 0 ? color : darken(color, 0.25);
              ctx.lineWidth = strandWidth;
            }
            ctx.stroke();
          }
        }
      }
    }
  },
};
