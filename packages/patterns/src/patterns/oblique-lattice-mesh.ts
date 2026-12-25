import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Spacing between diagonal lattice lines, as a fraction of the short axis.
  { type: 'slider', key: 'density', label: 'Density', min: 6, max: 24, step: 1, defaultValue: 12 },
  // Slant of the rhombic mesh — how far the two diagonal families lean apart.
  { type: 'slider', key: 'slant', label: 'Slant', min: 0.3, max: 1.4, step: 0.05, defaultValue: 0.7 },
  // Line weight of the lattice strokes.
  { type: 'slider', key: 'weight', label: 'Line Weight', min: 1, max: 6, step: 0.5, defaultValue: 2 },
  granularityParam({ label: 'Mesh Scale' }),
];

/**
 * Oblique Lattice Mesh — an oblique (rhombic) lattice woven from two families of
 * diagonal lines crossing at a non-right angle, set by a slant control. Cells are
 * leaning parallelograms rather than squares — a diagonal grid.
 */
// scheme-mode: semantic — bg field with two diagonal line families from the fg pool
export const obliqueLatticeMesh: PatternGenerator = {
  name: 'oblique-lattice-mesh',
  displayName: 'Oblique Lattice Mesh',
  description: 'Rhombic lattice of two diagonal line families crossing at a slanted angle',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const slant = getParam(options, paramDefs, 'slant');
    const weight = getParam(options, paramDefs, 'weight');
    const granularity = getParam(options, paramDefs, 'granularity');

    const spacing = (Math.min(width, height) / density) / granularity;
    const colorA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const colorB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    // Slant offsets: family A rises to the right, family B falls — slant sets the lean.
    const dxA = slant;
    const dxB = -slant;
    const span = Math.hypot(width, height) + spacing * 4;
    const lineCount = Math.ceil((width + Math.abs(dxA) * height + Math.abs(dxB) * height + span) / spacing) + 8;

    ctx.lineWidth = weight;
    ctx.lineCap = 'round';

    // Family A — diagonal lines x = i*spacing + slant*y.
    ctx.strokeStyle = colorA;
    for (let i = -lineCount; i < lineCount; i++) {
      const x0 = i * spacing;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + dxA * height, height);
      ctx.stroke();
    }

    // Family B — diagonal lines x = i*spacing + (-slant)*y.
    ctx.strokeStyle = colorB;
    for (let i = -lineCount; i < lineCount; i++) {
      const x0 = i * spacing;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + dxB * height, height);
      ctx.stroke();
    }
  },
};
