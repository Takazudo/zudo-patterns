import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'filamentDensity',
    label: 'Filament Density',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'branchProb',
    label: 'Branch Probability',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.15,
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

// scheme-mode: minimal-2
export const myceliumNetwork: PatternGenerator = {
  name: 'mycelium-network',
  displayName: 'Mycelium Network',
  description: 'A fungal web of hyphae threading the dark, fine filaments branching and anastomosing into a tangled growth front of pale rootlike strands.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const filamentDensity = Math.round(getParam(options, paramDefs, 'filamentDensity'));
    const branchProb = getParam(options, paramDefs, 'branchProb');
    const granularity = getParam(options, paramDefs, 'granularity');

    const fg1 = fgColors[0 % fgColors.length];
    const fg2 = fgColors[1 % fgColors.length];

    // Number of seed points
    const numSeeds = Math.max(3, Math.floor(filamentDensity * granularity));

    // Filament step size
    const stepSize = Math.max(2, Math.min(width, height) * 0.015);
    // Max steps per filament — bounded by canvas area
    const maxSteps = Math.min(Math.floor(width * height * 0.001), 300);

    ctx.lineCap = 'round';

    // Grow filaments from each seed using random walk with branching
    for (let s = 0; s < numSeeds; s++) {
      // Seed position (unconditional rand calls)
      const sx = rand() * width;
      const sy = rand() * height;
      const colorChoice = rand() > 0.5;

      const color = colorChoice ? fg1 : fg2;
      const alpha = 0.5 + rand() * 0.4;

      // Stack of active filament heads: [x, y, angle, remaining_steps]
      type Head = [number, number, number, number];
      const stack: Head[] = [[sx, sy, rand() * Math.PI * 2, maxSteps]];

      while (stack.length > 0) {
        const head = stack.pop()!;
        let [x, y, angle, steps] = head;

        if (steps <= 0) continue;

        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.lineWidth = Math.max(0.3, stepSize * 0.15);
        ctx.beginPath();
        ctx.moveTo(x, y);

        for (let i = 0; i < steps; i++) {
          // Random angle drift
          angle += (rand() * 2 - 1) * 0.4;
          const nx = x + Math.cos(angle) * stepSize;
          const ny = y + Math.sin(angle) * stepSize;

          ctx.lineTo(nx, ny);
          x = nx;
          y = ny;

          // Branching — use unconditional rand, branch on value
          const branchR = rand();
          if (branchR < branchProb && steps - i > 10 && stack.length < numSeeds * 3) {
            const branchAngle = angle + (rand() * 2 - 1) * 1.2;
            stack.push([x, y, branchAngle, Math.floor((steps - i) * 0.5)]);
          }

          // Stop if out of bounds
          if (x < -10 || x > width + 10 || y < -10 || y > height + 10) break;
        }
        ctx.stroke();
      }
    }
  },
};
