import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 24,
    max: 140,
    step: 1,
    defaultValue: 64,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): multiplies tile size.
  granularityParam(),
  {
    key: 'radiusScale',
    label: 'Radius Scale',
    type: 'slider',
    min: 0.4,
    max: 1,
    step: 0.02,
    defaultValue: 0.9,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — rotates which fg colors fill the shapes.
  colorOffsetParam(),
];

/**
 * Bauhaus-circles — a grid of square tiles, each filled with either a full
 * circle or a quarter-circle color block rotated to one of four corners.
 * Crisp primary-shape color blocking in classic Bauhaus style.
 */
// scheme-mode: semantic — bg + circle/quarter-circle blocks from fg pool
export const bauhausCircles: PatternGenerator = {
  name: 'bauhaus-circles',
  displayName: 'Bauhaus Circles',
  description: 'Quarter-circle and circle color blocks on a grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const tile = getParam(options, paramDefs, 'tileSize') * granularity;
    const radiusScale = getParam(options, paramDefs, 'radiusScale');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const kind = Math.floor(rand() * 3); // 0 full circle, 1 quarter, 2 two quarters
        const quarter = Math.floor(rand() * 4);
        const colorIdx = Math.floor(rand() * fgColors.length);
        const colorIdx2 = Math.floor(rand() * fgColors.length);

        const tx = col * tile;
        const ty = row * tile;

        if (tx > width || ty > height || tx + tile < 0 || ty + tile < 0) continue;

        ctx.save();
        ctx.translate(tx + tile / 2, ty + tile / 2);
        ctx.rotate((quarter * Math.PI) / 2);
        ctx.translate(-tile / 2, -tile / 2);

        if (kind === 0) {
          ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
          ctx.beginPath();
          ctx.arc(tile / 2, tile / 2, (tile / 2) * radiusScale, 0, Math.PI * 2);
          ctx.fill();
        } else if (kind === 1) {
          ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, tile * radiusScale, 0, Math.PI / 2);
          ctx.closePath();
          ctx.fill();
        } else {
          // two opposite quarter circles
          ctx.fillStyle = fgColors[wrapIndex(colorIdx + colorOffset, fgColors.length)];
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, tile * radiusScale, 0, Math.PI / 2);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = fgColors[wrapIndex(colorIdx2 + colorOffset, fgColors.length)];
          ctx.beginPath();
          ctx.moveTo(tile, tile);
          ctx.arc(tile, tile, tile * radiusScale, Math.PI, Math.PI * 1.5);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }
    }
  },
};
