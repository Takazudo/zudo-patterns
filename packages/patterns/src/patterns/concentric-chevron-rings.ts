import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    // Vertical gap between successive chevron contour rings.
    key: 'ringSpacing',
    label: 'Ring Spacing',
    type: 'slider',
    min: 8,
    max: 48,
    step: 1,
    defaultValue: 18,
  },
  {
    // Slope of each chevron arm: rise over run from the apex outward.
    key: 'armSlope',
    label: 'Arm Slope',
    type: 'slider',
    min: 0.3,
    max: 2.5,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    // Stroke thickness of each contour ring relative to ring spacing.
    key: 'ringWeight',
    label: 'Ring Weight',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.32,
  },
];

/**
 * Concentric Chevron Rings — nested V-shaped contour lines radiating outward
 * from a single shared apex, like a topographic map drawn entirely with
 * chevrons. Each ring is the same V translated downward by the ring spacing,
 * so the field reads as a stack of expanding arrowheads pointing up. Distinct
 * from grid-tiled nested vees: there is ONE apex column and the rings nest
 * around it across the whole canvas.
 */
// scheme-mode: semantic — bg + chevron contour strokes from fg pool
export const concentricChevronRings: PatternGenerator = {
  name: 'concentric-chevron-rings',
  displayName: 'Concentric Chevron Rings',
  description:
    'Nested V-shaped contour lines radiating from one shared apex, stacking into expanding upward arrowheads like a chevron topographic map',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringSpacing = getParam(options, paramDefs, 'ringSpacing') / granularity;
    const armSlope = getParam(options, paramDefs, 'armSlope');
    const ringWeight = getParam(options, paramDefs, 'ringWeight');

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(0.5, ringSpacing * ringWeight);

    // Single shared apex centred horizontally; arms descend with armSlope.
    const apexX = width / 2;
    // The V's vertical drop from apex to each side edge.
    const drop = apexX * armSlope;

    // Count rings to fully cover from above the top edge to below the bottom,
    // extending +4 spacings beyond bounds so no edge gap appears.
    const ringCount = Math.ceil((height + drop) / ringSpacing) + 8;
    // First ring's apex starts above the canvas so the topmost ring is covered.
    const firstApexY = -drop - 4 * ringSpacing;

    for (let i = 0; i < ringCount; i++) {
      // Consume rand() unconditionally for PRNG stability, then branch on value.
      const colorJitter = rand();
      const apexY = firstApexY + i * ringSpacing;

      // Skip rings whose entire V is below the canvas (apex already past bottom).
      if (apexY - 1 > height) continue;

      ctx.strokeStyle = fgColors[(i + Math.floor(colorJitter * fgColors.length)) % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(0, apexY + drop);
      ctx.lineTo(apexX, apexY);
      ctx.lineTo(width, apexY + drop);
      ctx.stroke();
    }
  },
};
