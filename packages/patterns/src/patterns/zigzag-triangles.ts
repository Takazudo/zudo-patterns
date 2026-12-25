import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

// Fg color index options (0..6 covering the 7 fg palette slots)
const COLOR_IDX_OPTIONS = [0, 1, 2, 3, 4, 5, 6].map((v) => ({ value: v, label: `Color ${v + 1}` }));

const paramDefs: ParamDef[] = [
  {
    key: 'bandHeight',
    label: 'Band Height (Granularity)',
    type: 'slider',
    min: 8,
    max: 80,
    step: 1,
    defaultValue: 28,
  },
  {
    // First checkerboard color — index into shuffled fg palette
    key: 'colorA',
    label: 'Color A',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Second checkerboard color — index into shuffled fg palette; can equal colorA (flat render)
    key: 'colorB',
    label: 'Color B',
    type: 'select',
    options: COLOR_IDX_OPTIONS,
    defaultValue: 0,
  },
  {
    // Triangle base-to-height aspect ratio (triWidth = bandHeight * triAspect)
    key: 'triAspect',
    label: 'Triangle Aspect',
    type: 'slider',
    min: 0.5,
    max: 4.0,
    step: 0.1,
    defaultValue: 2.0,
    advanced: true,
  },
];

/**
 * Alternating-color triangle zigzag bands — horizontal bands formed by rows of
 * alternating up/down triangles creating a sawtooth zigzag stripe across the canvas.
 */
// scheme-mode: semantic
export const zigzagTriangles: PatternGenerator = {
  name: 'zigzag-triangles',
  displayName: 'Zigzag Triangles',
  description: 'Alternating-color triangles forming horizontal zigzag bands across the canvas',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const bandHeight = getParam(options, paramDefs, 'bandHeight');
    const triAspect = getParam(options, paramDefs, 'triAspect');
    // Triangle base = bandHeight * triAspect (default 2.0 preserves original 2x constant)
    const triWidth = bandHeight * triAspect;

    const colorAIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorA')), fgColors.length - 1);
    const colorBIdx = Math.min(Math.floor(getParam(options, paramDefs, 'colorB')), fgColors.length - 1);
    const colorA = fgColors[colorAIdx];
    const colorB = fgColors[colorBIdx];

    // Anchor the triangle grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, bandHeight);
    const { ox: oxTri } = centeredGridOrigin(width, height, triWidth);
    const cols = Math.ceil(width / triWidth) + 4;
    const rows = Math.ceil(height / bandHeight) + 4;

    for (let row = -2; row < rows; row++) {
      const y = row * bandHeight + oy;

      for (let col = -2; col < cols; col++) {
        const x = col * triWidth + oxTri;
        // Alternate between up and down triangles per column
        const isUp = col % 2 === 0;
        ctx.fillStyle = (row + col) % 2 === 0 ? colorA : colorB;

        ctx.beginPath();
        if (isUp) {
          // Upward pointing triangle
          ctx.moveTo(x, y + bandHeight);
          ctx.lineTo(x + triWidth / 2, y);
          ctx.lineTo(x + triWidth, y + bandHeight);
        } else {
          // Downward pointing triangle
          ctx.moveTo(x, y);
          ctx.lineTo(x + triWidth, y);
          ctx.lineTo(x + triWidth / 2, y + bandHeight);
        }
        ctx.closePath();
        ctx.fill();
      }
    }
  },
};
