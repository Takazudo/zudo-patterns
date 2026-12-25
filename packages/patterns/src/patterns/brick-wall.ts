import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 32,
  },
  {
    key: 'aspectRatio',
    label: 'Brick Aspect',
    type: 'slider',
    min: 1.5,
    max: 4,
    step: 0.1,
    defaultValue: 2.5,
  },
  {
    key: 'mortarWidth',
    label: 'Mortar Width',
    type: 'slider',
    min: 0.5,
    max: 6,
    step: 0.5,
    defaultValue: 2,
  },
  // [hardcoded-const] Two-tone brick mix threshold was fixed at 0.5 (50/50 color1 vs color2).
  // Exposed as a 0..1 slider to bias the ratio of the two brick tones.
  {
    key: 'toneMix',
    label: 'Tone Mix',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which two palette colors become the brick tones.
  colorOffsetParam(),
];

/**
 * Running-bond brick wall — classic horizontal bricks with half-offset rows and
 * visible mortar gaps (background color shows through). Flat 2-tone: fg bricks
 * on bg mortar.
 */
// scheme-mode: semantic
export const brickWall: PatternGenerator = {
  name: 'brick-wall',
  displayName: 'Brick Wall',
  description: 'Running-bond brick layout with alternating row offsets and visible mortar gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const aspectRatio = getParam(options, paramDefs, 'aspectRatio');
    const mortarWidth = getParam(options, paramDefs, 'mortarWidth');
    const toneMix = getParam(options, paramDefs, 'toneMix');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const brickH = Math.max(4, tileSize);
    const brickW = brickH * aspectRatio;
    const mortar = Math.max(0.5, mortarWidth);

    // Use two fg tones for slight brick color variation
    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];

    const cols = Math.ceil(width / brickW) + 4;
    const rows = Math.ceil(height / brickH) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // brickW and brickH differ, so compute each axis offset independently.
    // Per-row half-brick horizontal offset is added on top of the centered base ox.
    const { ox } = centeredGridOrigin(width, height, brickW);
    const { oy } = centeredGridOrigin(width, height, brickH);

    // Consume rand() unconditionally for per-brick variation seeding
    const colorVariant: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      colorVariant.push(rand());
    }

    for (let row = -2; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : brickW / 2;
      const y = row * brickH + oy + mortar;

      for (let col = -2; col < cols; col++) {
        const x = col * brickW + offsetX + ox + mortar;

        if (x > width + brickW || y > height + brickH) continue;

        const idx = (row + 2) * (cols + 2) + (col + 2);
        const brickColor = colorVariant[idx % colorVariant.length] > toneMix ? color1 : color2;

        ctx.fillStyle = brickColor;
        ctx.fillRect(x, y, brickW - mortar * 2, brickH - mortar * 2);
      }
    }
  },
};
