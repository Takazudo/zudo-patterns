import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'tileWidth',
    label: 'Tile Width',
    min: 16,
    max: 80,
    step: 1,
    defaultValue: 36,
  },
  {
    type: 'slider',
    key: 'overlap',
    label: 'Course Overlap',
    min: 0.3,
    max: 0.75,
    step: 0.01,
    defaultValue: 0.55,
  },
];

/**
 * Roof tile shingles — overlapping rounded-bottom roof tiles (fish-scale /
 * shingle bond). Each course is offset half a tile and drawn back-to-front so
 * the lower course laps over the one above, with a shaded lower lip per tile.
 */
// scheme-mode: semantic — bg = shadow gap, fgColors = tile tints
export const roofTileShingles: PatternGenerator = {
  name: 'roof-tile-shingles',
  displayName: 'Roof Tile Shingles',
  description: 'Overlapping rounded roof shingles in offset courses',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tileW = Math.max(12, getParam(options, paramDefs, 'tileWidth') / granularity);
    const overlap = getParam(options, paramDefs, 'overlap');

    const tileH = tileW * 1.1;
    const courseStep = tileH * (1 - overlap);

    const { ox, oy } = centeredGridOrigin(width, height, courseStep);
    const rows = Math.ceil(height / courseStep) + 4;
    const cols = Math.ceil(width / tileW) + 4;
    const radius = tileW / 2;

    // Back-to-front: top courses first so lower courses overlap them.
    for (let row = -2; row < rows; row++) {
      const y = row * courseStep + oy;
      const rowOffset = row % 2 === 0 ? 0 : tileW / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * tileW + ox - rowOffset + radius;
        const tint = rand();
        if (cx < -tileW || cx > width + tileW || y > height + tileH) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        // Tile body: rounded-bottom shingle.
        ctx.fillStyle = darken(base, 0.85 + tint * 0.25);
        ctx.beginPath();
        ctx.moveTo(cx - radius, y);
        ctx.lineTo(cx - radius, y + tileH - radius);
        ctx.arc(cx, y + tileH - radius, radius, Math.PI, 0, true);
        ctx.lineTo(cx + radius, y);
        ctx.closePath();
        ctx.fill();
        // Shaded lower lip for depth.
        ctx.fillStyle = darken(base, 0.6);
        ctx.beginPath();
        ctx.arc(cx, y + tileH - radius, radius, Math.PI, 0, true);
        ctx.arc(cx, y + tileH - radius - radius * 0.18, radius, 0, Math.PI, false);
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
