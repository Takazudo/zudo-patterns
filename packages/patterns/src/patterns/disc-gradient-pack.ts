import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'baseRadius',
    label: 'Base Radius',
    type: 'slider',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'gradientStrength',
    label: 'Gradient Strength',
    type: 'slider',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Disc packing with gradient density. Circle radii vary smoothly across the
 * canvas (gradient field), creating dense small circles on one side and sparse
 * large circles on the other. Greedy non-overlapping placement.
 */
// scheme-mode: semantic
export const discGradientPack: PatternGenerator = {
  name: 'disc-gradient-pack',
  displayName: 'Disc Packing Gradient',
  description: 'Circles packed tightest where the field is dense and sparse where it thins, disc radii smoothly grading across the canvas to map an invisible density gradient.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseR = Math.max(2, getParam(options, paramDefs, 'baseRadius') / granularity);
    const gradStrength = getParam(options, paramDefs, 'gradientStrength');

    // Consume rand unconditionally for direction jitter
    const gradAngle = rand() * Math.PI * 2;

    // Radius field: r(x,y) = baseR * (1 + gradStrength * t)
    // where t = dot(normalized position, gradDir) in [-0.5..0.5]
    const cosA = Math.cos(gradAngle);
    const sinA = Math.sin(gradAngle);

    const radiusAt = (x: number, y: number): number => {
      const t = ((x / width - 0.5) * cosA + (y / height - 0.5) * sinA);
      return Math.max(2, baseR * (1 + gradStrength * t));
    };

    // Greedy placement: left-to-right, top-to-bottom scan
    // For each grid cell, try to place a circle of the local radius
    const placed: { cx: number; cy: number; r: number }[] = [];

    const overlaps = (cx: number, cy: number, r: number): boolean => {
      for (const p of placed) {
        const dx = cx - p.cx;
        const dy = cy - p.cy;
        if (dx * dx + dy * dy < (r + p.r) * (r + p.r)) return true;
      }
      return false;
    };

    const maxIterations = width * height;
    let iterations = 0;
    const stepSize = baseR * 0.8;

    let colorIdx = 0;
    for (let y = 0; y < height && iterations < maxIterations; y += stepSize) {
      for (let x = 0; x < width && iterations < maxIterations; x += stepSize) {
        iterations++;
        // Add some jitter to break the grid regularity
        const jx = x + (rand() - 0.5) * stepSize * 0.6;
        const jy = y + (rand() - 0.5) * stepSize * 0.6;
        const r = radiusAt(jx, jy);

        if (jx - r < 0 || jx + r > width || jy - r < 0 || jy + r > height) continue;
        if (overlaps(jx, jy, r)) continue;

        placed.push({ cx: jx, cy: jy, r });
        ctx.beginPath();
        ctx.arc(jx, jy, r, 0, Math.PI * 2);
        ctx.fillStyle = fgColors[colorIdx % fgColors.length];
        ctx.fill();
        colorIdx++;
      }
    }

    // Ensure at least one circle is drawn at center for 64x64
    if (placed.length === 0) {
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, Math.min(baseR, Math.min(width, height) / 4), 0, Math.PI * 2);
      ctx.fillStyle = fgColors[0];
      ctx.fill();
    }
  },
};
