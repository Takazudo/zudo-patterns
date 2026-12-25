import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'radialCracks', label: 'Radial Cracks', min: 4, max: 24, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 2, max: 10, step: 1, defaultValue: 5 },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

// scheme-mode: minimal-2
export const shatteredPane: PatternGenerator = {
  name: 'shattered-pane',
  displayName: 'Shattered Pane',
  description:
    'Safety glass burst from an impact point, radial fracture rays crossed by concentric stress rings dividing the pane into a starburst of jagged splinters.',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const granularity = getParam(options, paramDefs, 'granularity');
    const radialCracks = getParam(options, paramDefs, 'radialCracks');
    const ringCount = getParam(options, paramDefs, 'ringCount');

    // Impact point — slightly off-center
    const impactX = width * (0.4 + rand() * 0.2);
    const impactY = height * (0.4 + rand() * 0.2);

    const numRadial = Math.max(4, Math.round(radialCracks * granularity));
    const numRings = Math.max(2, Math.round(ringCount * granularity));
    const maxRadius = Math.hypot(width, height) * 0.7;
    const lineW = Math.max(0.5, 1 / granularity);

    ctx.save();
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = lineW;

    // Draw radial cracks from impact point with jitter for jagged look
    for (let i = 0; i < numRadial; i++) {
      const baseAngle = (i / numRadial) * Math.PI * 2;
      // Consume rand unconditionally
      const jitter = rand() * 0.3 - 0.15;
      const angle = baseAngle + jitter;
      const segLen = maxRadius / (rand() * 2 + 2);

      // Draw crack as series of slightly jittered segments
      let cx = impactX;
      let cy = impactY;
      const segments = Math.max(3, Math.round(numRings + 2));
      const segmentLength = segLen / segments;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      for (let s = 0; s < segments; s++) {
        const segJitter = rand() * 0.15 - 0.075;
        const segAngle = angle + segJitter;
        cx += Math.cos(segAngle) * segmentLength;
        cy += Math.sin(segAngle) * segmentLength;
        ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }

    // Draw concentric ring cracks (ellipses with jitter)
    for (let r = 0; r < numRings; r++) {
      const radius = (maxRadius * (r + 1)) / (numRings + 1) * 0.6;
      // Consume rand for spacing jitter
      const jitterR = rand() * radius * 0.1;
      const ellipseA = radius + jitterR;
      const ellipseB = radius * (0.8 + rand() * 0.3);
      // Consume rand for rotation
      const rotation = rand() * 0.3;

      ctx.save();
      ctx.lineWidth = lineW * Math.max(0.5, 1 - r * 0.1);
      ctx.beginPath();
      ctx.ellipse(impactX, impactY, ellipseA, ellipseB, rotation, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw small impact star at center
    const impactR = Math.max(2, 4 / granularity);
    ctx.lineWidth = lineW * 1.5;
    for (let s = 0; s < 8; s++) {
      const angle = (s / 8) * Math.PI * 2;
      const jitter = rand() * 0.2;
      ctx.beginPath();
      ctx.moveTo(impactX, impactY);
      ctx.lineTo(
        impactX + Math.cos(angle + jitter) * impactR,
        impactY + Math.sin(angle + jitter) * impactR,
      );
      ctx.stroke();
    }

    ctx.restore();
  },
};
