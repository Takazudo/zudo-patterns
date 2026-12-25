import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scaleColumns',
    label: 'Scale Columns',
    min: 3,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    // Number of concentric rim arcs drawn inside each scale (the imbrication "fan").
    key: 'rimCount',
    label: 'Rim Arcs',
    type: 'slider',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    // How far each scale row drops relative to the scale radius — controls overlap depth.
    key: 'overlap',
    label: 'Overlap Depth',
    type: 'slider',
    min: 0.35,
    max: 0.85,
    step: 0.01,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Interlocking Scale Imbrication — overlapping fish-scale shells arranged in
 * offset rows so each scale tucks under the row above (imbrication). Every scale
 * is a filled half-disc topped with concentric rim arcs forming a layered fan,
 * and rows are painted back-to-front so the overlap reads as physical depth.
 */
// scheme-mode: semantic — bg + scale body / rim arcs from fg pool
export const interlockingScaleImbrication: PatternGenerator = {
  name: 'interlocking-scale-imbrication',
  displayName: 'Interlocking Scale Imbrication',
  description:
    'Overlapping fish-scale shells tucked into offset rows with concentric rim-arc fans, painted back-to-front so each scale layers under the one above like roofing tiles.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const scaleColumns = Math.max(3, Math.round(getParam(options, paramDefs, 'scaleColumns')));
    const rimCount = Math.max(1, Math.round(getParam(options, paramDefs, 'rimCount')));
    const overlap = getParam(options, paramDefs, 'overlap');

    // Scale half-width drives radius; granularity scales it (higher = larger scales).
    const scaleW = (width / scaleColumns) / granularity;
    const radius = scaleW;
    const rowStep = radius * overlap;

    const cols = Math.ceil(width / scaleW) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    // Anchor the scale lattice about the canvas center so granularity grows symmetrically.
    const { ox, oy } = centeredGridOrigin(width, height, scaleW);

    // Per-row color rotation, consumed unconditionally for PRNG stability.
    const rowColorSeed: number[] = [];
    for (let row = -2; row < rows; row++) {
      rowColorSeed.push(Math.floor(rand() * fgColors.length));
    }

    // Back-to-front: top rows first so lower rows overlap them (painter's algorithm).
    for (let row = -2; row < rows; row++) {
      const cy = row * rowStep + oy;
      // Alternate half-step horizontal offset per row for the imbrication brickwork.
      const rowShift = row % 2 === 0 ? 0 : scaleW / 2;
      const baseColorIdx = rowColorSeed[row + 2];

      for (let col = -2; col < cols; col++) {
        const cx = col * scaleW + rowShift + ox + scaleW / 2;

        if (cx < -scaleW || cx > width + scaleW || cy < -radius || cy > height + radius) continue;

        const bodyColor = fgColors[wrapIndex(baseColorIdx + col, fgColors.length)];

        // Scale body: a filled downward bulge (half-disc) anchored at this cell.
        ctx.fillStyle = bodyColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI, false);
        ctx.closePath();
        ctx.fill();

        // Concentric rim arcs forming the layered fan inside the scale.
        for (let r = 1; r <= rimCount; r++) {
          const t = r / (rimCount + 1);
          const rimColor = fgColors[wrapIndex(baseColorIdx + col + r, fgColors.length)];
          ctx.strokeStyle = rimColor;
          ctx.lineWidth = Math.max(0.6, (radius / (rimCount + 1)) * 0.5);
          ctx.beginPath();
          ctx.arc(cx, cy, radius * (1 - t), 0, Math.PI, false);
          ctx.stroke();
        }
      }
    }
  },
};
