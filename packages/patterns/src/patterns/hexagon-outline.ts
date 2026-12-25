import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'tileSize',
    label: 'Hex Size (Granularity)',
    type: 'slider',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 24,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 5,
    step: 0.25,
    defaultValue: 1.5,
  },
  // [hardcoded-const] Checkerboard color-flip probability was fixed at 15% (threshold 0.85).
  // Exposed as a 0..1 slider — higher values = more hexes flip their checkerboard color.
  {
    key: 'colorNoise',
    label: 'Color Noise',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.15,
    advanced: true,
  },
  // [rng-choice] fg palette shuffle offset — which two palette colors are used for hex outlines.
  colorOffsetParam(),
];

/**
 * Hexagon Outline — thin 2-color hex outline grid. Outline only, no fill, no
 * gradient, no bevel. Each hex alternates between two fg colors based on its
 * grid position.
 * Distinct from kikko (ornamental tortoiseshell) and honeycomb-cells (filled
 * 3D beveled wells).
 */
// scheme-mode: semantic
export const hexagonOutline: PatternGenerator = {
  name: 'hexagon-outline',
  displayName: 'Hexagon Outline',
  description: 'Thin 2-color hexagonal outline grid — clean flat line-art',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const tileSize = getParam(options, paramDefs, 'tileSize');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorNoise = getParam(options, paramDefs, 'colorNoise');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const radius = Math.max(4, tileSize);
    // Flat-top hexagon geometry
    const hexW = Math.sqrt(3) * radius;
    const hexH = 2 * radius;
    const colStep = hexW;
    const rowStep = hexH * 0.75;

    const color1 = fgColors[wrapIndex(colorOffset, fgColors.length)];
    const color2 = fgColors[wrapIndex(colorOffset + 1, fgColors.length)];

    // Anchor the hex lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". X-pitch (colStep) ≠ Y-pitch (rowStep) → per-axis call. The per-row
    // half-cell X offset is preserved on top of the centered origin (never doubled). At
    // tileSize default (granularity=1) the offsets vanish.
    const { ox } = centeredGridOrigin(width, height, colStep);
    const { oy } = centeredGridOrigin(width, height, rowStep);

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    // Consume rand() unconditionally
    const colorChoice: number[] = [];
    for (let i = 0; i < (cols + 2) * (rows + 2); i++) {
      colorChoice.push(rand());
    }

    ctx.lineWidth = Math.max(0.5, lineWidth);

    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      const offsetX = row % 2 === 0 ? 0 : colStep / 2;

      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + offsetX + ox;

        if (cx > width + hexW || cy > height + hexH) continue;

        const idx = (row + 2) * (cols + 2) + (col + 2);
        // Alternate between two colors: checkerboard-ish plus noise-driven color flips.
        // colorNoise is a 0..1 fraction of hexes that flip their checkerboard assignment.
        const v = colorChoice[idx % colorChoice.length];
        const useColor2 = ((row + col) % 2 === 0) !== (v > 1 - colorNoise);
        ctx.strokeStyle = useColor2 ? color2 : color1;

        // Draw flat-top hexagon path (outline only)
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          // Flat-top: first vertex at angle 0 (3 o'clock)
          const angle = (Math.PI / 3) * i;
          const x = cx + Math.cos(angle) * radius;
          const y = cy + Math.sin(angle) * radius;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
