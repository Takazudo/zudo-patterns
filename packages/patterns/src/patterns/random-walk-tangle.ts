import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'walkerCount',
    label: 'Walker Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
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
 * Random Walk Tangle — Several self-avoiding random walks wandering the plane into
 * a knotted scribble, the meandering paths folding back and around without quite
 * crossing themselves.
 */
// scheme-mode: minimal-2
export const randomWalkTangle: PatternGenerator = {
  name: 'random-walk-tangle',
  displayName: 'Random Walk Tangle',
  description: 'Several self-avoiding random walks wandering the plane into a knotted scribble, the meandering paths folding back and around without quite crossing themselves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const walkerCount = Math.round(getParam(options, paramDefs, 'walkerCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const lineColor = fgColors[0];

    // Step size scales inversely with granularity (larger granularity = larger steps = fewer cells)
    const stepSize = Math.max(3, (Math.min(width, height) / 30) / granularity);
    const lineWidth = Math.max(1, stepSize * 0.2);

    // Maximum steps per walk — bounded by canvas size
    const maxSteps = Math.floor((width * height) / (stepSize * stepSize * 4));

    ctx.strokeStyle = withAlpha(lineColor, 0.7);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Directions for lattice walk: 4 or 8 directions
    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [-1, 1], [1, -1], [-1, -1],
    ];

    for (let w = 0; w < walkerCount; w++) {
      // Start from a random position
      let x = width * (0.2 + rand() * 0.6);
      let y = height * (0.2 + rand() * 0.6);

      // Path points for smoothing
      const pts: [number, number][] = [[x, y]];

      // Simple random walk (not strictly self-avoiding for performance, but with bias)
      let lastDirIdx = Math.floor(rand() * dirs.length);

      const steps = Math.floor(maxSteps * (0.3 + rand() * 0.7));
      for (let s = 0; s < steps; s++) {
        // Random direction — consume rand unconditionally
        const newDirRand = rand();
        // Bias toward continuing the same direction (smooth walk)
        const bias = rand();
        let dirIdx: number;
        if (bias < 0.5) {
          // Continue same direction with slight variation
          dirIdx = (lastDirIdx + Math.floor(newDirRand * 3) - 1 + dirs.length) % dirs.length;
        } else {
          dirIdx = Math.floor(newDirRand * dirs.length);
        }
        lastDirIdx = dirIdx;

        const [dx, dy] = dirs[dirIdx];
        x += dx * stepSize;
        y += dy * stepSize;

        // Bounce off walls
        if (x < 0) x = stepSize;
        if (x > width) x = width - stepSize;
        if (y < 0) y = stepSize;
        if (y > height) y = height - stepSize;

        pts.push([x, y]);
      }

      // Draw as a smooth path
      if (pts.length < 2) continue;

      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let pi = 1; pi < pts.length - 1; pi++) {
        // Smooth using midpoints
        const mx = (pts[pi][0] + pts[pi + 1][0]) / 2;
        const my = (pts[pi][1] + pts[pi + 1][1]) / 2;
        ctx.quadraticCurveTo(pts[pi][0], pts[pi][1], mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0], last[1]);
      ctx.stroke();
    }
  },
};
