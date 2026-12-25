import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Tile Size (Granularity)',
    type: 'slider',
    min: 10,
    max: 80,
    step: 1,
    defaultValue: 36,
  },
  {
    key: 'groutWidth',
    label: 'Grout Line Width',
    type: 'slider',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 2.5,
  },
  // [hardcoded-const] Tile aspect ratio was fixed at 2:1 (tileW = tileH * 2).
  // Exposed to allow changing from wide subway tiles to square or taller formats.
  {
    key: 'tileAspect',
    label: 'Tile Aspect',
    type: 'slider',
    min: 1,
    max: 4,
    step: 0.1,
    defaultValue: 2,
    advanced: true,
  },
  // [hardcoded-const] Accent-stroke fraction threshold was fixed at 0.8 (~20% accent tiles).
  // Exposed as a 0..1 slider — higher values = fewer accent-colored tiles.
  {
    key: 'accentFraction',
    label: 'Accent Fraction',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which palette color becomes the stroke vs accent.
  colorOffsetParam(),
];

/**
 * Subway tile — classic wide low-aspect outlined rectangles with half-offset rows.
 * Line-art only: thin stroked grout lines on bg, no fill. Running-bond offset rows.
 * Distinct from brick-wall (filled) and tile-offset (filled square blocks).
 */
// scheme-mode: semantic
export const subwayTile: PatternGenerator = {
  name: 'subway-tile',
  displayName: 'Subway Tile',
  description: 'Outlined wide rectangular subway tiles with running-bond offset and visible grout lines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const groutWidth = getParam(options, paramDefs, 'groutWidth');
    const tileAspect = getParam(options, paramDefs, 'tileAspect');
    const accentFraction = getParam(options, paramDefs, 'accentFraction');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const tileH = Math.max(6, tileSize);
    const tileW = tileH * tileAspect;
    const grout = Math.max(1, groutWidth);

    // Use fg color for the outline strokes
    const strokeColor = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const accentColor = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];

    const cols = Math.ceil(width / tileW) + 4;
    const rows = Math.ceil(height / tileH) + 4;

    // Anchor base grid about the canvas center so granularity scales symmetrically.
    // tileW and tileH differ, so compute each axis offset independently.
    // Per-row half-tile horizontal offset is added on top of the centered base ox.
    const { ox } = centeredGridOrigin(width, height, tileW);
    const { oy } = centeredGridOrigin(width, height, tileH);

    // Consume rand() unconditionally
    const strokeVariant: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      strokeVariant.push(rand());
    }

    ctx.lineWidth = grout;

    for (let row = -2; row < rows; row++) {
      const offsetX = row % 2 === 0 ? 0 : tileW / 2;
      const y = row * tileH + oy;

      for (let col = -2; col < cols; col++) {
        const x = col * tileW + offsetX + ox;

        if (x > width + tileW || y > height + tileH) continue;

        const idx = (row + 2) * (cols + 2) + (col + 2);
        const useAccent = strokeVariant[idx % strokeVariant.length] > accentFraction;

        // Draw outline only — no fill — to make grout lines visible
        ctx.strokeStyle = useAccent ? accentColor : strokeColor;
        ctx.strokeRect(
          x + grout / 2,
          y + grout / 2,
          tileW - grout,
          tileH - grout,
        );
      }
    }
  },
};
