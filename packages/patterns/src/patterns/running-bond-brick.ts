import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, darken, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    type: 'slider',
    key: 'brickRatio',
    label: 'Brick Aspect Ratio',
    min: 1.5,
    max: 4,
    step: 0.1,
    defaultValue: 2.4,
  },
  {
    type: 'slider',
    key: 'groutWidth',
    label: 'Grout Width',
    min: 0,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
];

/**
 * Running-bond brick wall — the classic half-offset masonry bond where each
 * course is shifted half a brick from the course above. Per-brick tint variation
 * gives a natural fired-clay look; grout shows through as the background colour.
 */
// scheme-mode: semantic — bg = grout, fgColors = brick tints
export const runningBondBrick: PatternGenerator = {
  name: 'running-bond-brick',
  displayName: 'Running Bond Brick',
  description: 'Half-offset brick courses with grout lines and per-brick tint',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const brickRatio = getParam(options, paramDefs, 'brickRatio');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');

    const brickH = Math.max(6, height / 12 / granularity);
    const brickW = brickH * brickRatio;

    const { ox, oy } = centeredGridOrigin(width, height, brickH);
    const rows = Math.ceil(height / brickH) + 4;
    const cols = Math.ceil(width / brickW) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * brickH + oy;
      const rowOffset = row % 2 === 0 ? 0 : brickW / 2;
      for (let col = -2; col < cols; col++) {
        const x = col * brickW + ox - rowOffset;
        // unconditional rand() — per-brick tint pick
        const tint = rand();
        if (x > width + brickW || y > height + brickH) continue;
        const base = fgColors[Math.floor(tint * fgColors.length) % fgColors.length];
        ctx.fillStyle = darken(base, (tint - 0.5) * 0.25);
        ctx.fillRect(
          x + groutWidth / 2,
          y + groutWidth / 2,
          brickW - groutWidth,
          brickH - groutWidth,
        );
      }
    }
  },
};
