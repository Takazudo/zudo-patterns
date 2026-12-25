import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { COLOR_OFFSET_OPTIONS, setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size (Granularity)',
    type: 'slider',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'ringThickness',
    label: 'Ring Thickness',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
  },
  {
    key: 'colorOffset',
    label: 'Color Rotation',
    type: 'select',
    options: COLOR_OFFSET_OPTIONS,
    defaultValue: 0,
    // Rotates the ring color cycling start position; varies by seed.
  },
  {
    key: 'overlapFactor',
    label: 'Interlock Overlap',
    type: 'slider',
    min: 1.1,
    max: 1.8,
    step: 0.02,
    defaultValue: 1.42,
    // Grid step as multiple of radius; 1.42 is the original chainmail interlock constant.
    // Keep ≥1.1 (rings still link) and ≤1.8 (rings still overlap visually).
    advanced: true,
  },
];

/**
 * Rings Interlock — interlocking thick ring outlines in a chainmail / Olympic style.
 * Rings link at their edges with visible gaps at centers, distinct from shippo
 * (which uses filled overlapping circles at step=radius to create petal negative space).
 *
 * Key distinction from shippo: step ≈ radius*1.4 (edge-to-edge touch, not deep overlap)
 * and thick stroke bands (no inner accent circle). Background shows through ring centers.
 */
// scheme-mode: semantic
export const ringsInterlock: PatternGenerator = {
  name: 'rings-interlock',
  displayName: 'Rings Interlock',
  description: 'Interlocking thick ring outlines in chainmail / Olympic style with visible gaps',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const thicknessFactor = getParam(options, paramDefs, 'ringThickness');
    const overlapFactor = getParam(options, paramDefs, 'overlapFactor');

    // Radius and spacing: rings link at edges but centers stay open (not shippo overlap).
    // step = radius * overlapFactor; default 1.42 ensures rings just touch at their midpoints
    // on neighboring cells, creating the chainmail interlock with background visible through centers.
    const radius = cell * 0.48;
    const step = radius * overlapFactor;

    // Thick stroke — ring reads as a solid band, not a thin outline.
    const strokeWidth = radius * thicknessFactor * 2;

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string =>
      fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = strokeWidth;

    const cols = Math.ceil(width / step) + 4;
    const rows = Math.ceil(height / step) + 4;

    // Center the ring lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, step);

    let idx = 0;
    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Offset odd rows by half step for diagonal interlock (like chainmail).
        const cx = col * step + (row % 2 !== 0 ? step / 2 : 0) + ox;
        const cy = row * step + oy;

        if (cx + radius < -strokeWidth || cx - radius > width + strokeWidth ||
            cy + radius < -strokeWidth || cy - radius > height + strokeWidth) {
          idx++;
          continue;
        }

        ctx.strokeStyle = pick(idx);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.stroke();

        idx++;
      }
    }
  },
};
