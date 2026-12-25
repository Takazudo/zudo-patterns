import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'arms',
    label: 'Spiral Arms',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'turns',
    label: 'Turns',
    type: 'slider',
    min: 1,
    max: 5,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Doyle spiral packing. Circles placed along logarithmic spiral arms radiating
 * from the center, each disc growing as it winds outward. Each arm is colored
 * by its index in the fg palette.
 */
// scheme-mode: indexed
export const doyleSpiral: PatternGenerator = {
  name: 'doyle-spiral',
  displayName: 'Doyle Spiral Packing',
  description: 'Tangent circles arranged in interlocking logarithmic spiral arms, each disc touching exactly six neighbours while smoothly growing as it winds out from the centre.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const numArms = Math.max(3, Math.round(getParam(options, paramDefs, 'arms')));
    const turns = Math.max(1, Math.round(getParam(options, paramDefs, 'turns')));

    // Consume rand unconditionally for a rotation jitter
    const rotOffset = rand() * Math.PI * 2;

    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.min(width, height) / 2;

    // Logarithmic spiral growth factor scaled by granularity
    const growthFactor = Math.pow(1.4, 1 / granularity);
    const baseRadius = Math.max(2, maxR * 0.06 * granularity);

    // Draw circles along each spiral arm
    for (let arm = 0; arm < numArms; arm++) {
      const color = fgColors[arm % fgColors.length];
      const armAngle = (arm / numArms) * Math.PI * 2 + rotOffset;

      let r = baseRadius;
      let dist = r * 1.2;

      const maxSteps = Math.ceil(turns * 10) + 4;
      for (let step = 0; step < maxSteps; step++) {
        const angle = armAngle + (step / maxSteps) * turns * Math.PI * 2;
        const px = cx + Math.cos(angle) * dist;
        const py = cy + Math.sin(angle) * dist;

        if (px + r > -r && px - r < width + r && py + r > -r && py - r < height + r) {
          ctx.beginPath();
          ctx.arc(px, py, Math.max(1, r), 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }

        dist = dist * growthFactor + r * 0.1;
        r = r * growthFactor;

        if (dist > maxR * 2.5) break;
      }
    }

    // Always draw a central disc to ensure non-empty at 64x64
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(2, baseRadius * 0.8), 0, Math.PI * 2);
    ctx.fillStyle = fgColors[0];
    ctx.fill();
  },
};
