import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'seedDensity',
    label: 'Seed Density',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'stepCount',
    label: 'Integration Steps',
    min: 30,
    max: 300,
    step: 10,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.3,
    max: 2.5,
    step: 0.1,
    defaultValue: 0.8,
  },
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

/**
 * Phase Portrait — ODE trajectory curves spiralling toward/away from fixed points.
 * Uses a linear system (saddle + spiral) to create a classic differential-equation
 * phase-plane diagram.
 */
// scheme-mode: minimal-2
export const phasePortrait: PatternGenerator = {
  name: 'phase-portrait',
  displayName: 'Phase Portrait',
  description: 'Trajectory curves of a dynamical system spiralling toward and away from fixed points, the saddle-and-spiral choreography of a differential-equation phase plane.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Consume rand unconditionally for system params
    const systemChoice = rand(); // picks spiral vs saddle blend
    const twist = rand() * 0.5 + 0.3; // 0.3..0.8

    const granularity = getParam(options, paramDefs, 'granularity');
    const seedDensity = getParam(options, paramDefs, 'seedDensity');
    const stepCount = getParam(options, paramDefs, 'stepCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    // Map canvas coords to phase space [-2, 2]
    const scale = 4 / (Math.min(width, height) * granularity);
    const cx = width / 2;
    const cy = height / 2;

    // ODE: dx/dt = a*x + b*y, dy/dt = c*x + d*y
    // Spiral attractor: a = -0.1, b = -1, c = 1, d = -0.1
    // Blended with twist for variety
    const a = -0.15 * (1 + systemChoice * 0.5);
    const b = -(0.8 + twist * 0.4);
    const c = 0.8 + twist * 0.4;
    const d = -0.1 + systemChoice * 0.15;

    const dt = 0.05;

    const color = fgColors[0];
    ctx.strokeStyle = withAlpha(color, 0.65);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    const seeds = seedDensity;
    for (let row = 0; row < seeds; row++) {
      for (let col = 0; col < seeds; col++) {
        // Unconditional rand draws for seed jitter
        const jx = rand() * 0.2 - 0.1;
        const jy = rand() * 0.2 - 0.1;

        // Place seeds on a grid in phase space
        const px0 = -2 + (col + 0.5) * (4 / seeds) + jx;
        const py0 = -2 + (row + 0.5) * (4 / seeds) + jy;

        ctx.beginPath();
        const sx = cx + px0 / scale;
        const sy = cy + py0 / scale;
        ctx.moveTo(sx, sy);

        let px = px0;
        let py = py0;
        for (let s = 0; s < stepCount; s++) {
          const dpx = a * px + b * py;
          const dpy = c * px + d * py;
          px += dpx * dt;
          py += dpy * dt;
          const x = cx + px / scale;
          const y = cy + py / scale;
          if (x < -10 || x > width + 10 || y < -10 || y > height + 10) break;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
    }
  },
};
