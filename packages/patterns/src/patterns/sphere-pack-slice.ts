import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'sphereRadius',
    label: 'Sphere Radius',
    type: 'slider',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 20,
  },
  granularityParam(),
];

/**
 * Random sphere pack slice. Poisson-disc samples sphere centers, then draws
 * each sphere as a 2D cross-section disc (chord radius = sqrt(R^2 - d^2) where
 * d is a random cut depth). Shaded by radius bucket (3 buckets = indexed).
 */
// scheme-mode: indexed
export const spherePackSlice: PatternGenerator = {
  name: 'sphere-pack-slice',
  displayName: 'Random Sphere Pack Slice',
  description: 'A cross-section through randomly jammed equal spheres, discs of mixed radii where the cut grazed each ball, frozen as a granular packed-bed texture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sphereR = Math.max(4, getParam(options, paramDefs, 'sphereRadius') / granularity);

    // Minimum spacing between sphere centers
    const minSpacing = sphereR * 1.8;

    // Poisson-disc sampling: grid-accelerated
    const cellSize = minSpacing / Math.SQRT2;
    const gridW = Math.ceil(width / cellSize) + 1;
    const gridH = Math.ceil(height / cellSize) + 1;
    const grid: (number[] | null)[] = new Array(gridW * gridH).fill(null);

    const centers: number[][] = [];
    const active: number[][] = [];

    const gridIdx = (x: number, y: number) =>
      Math.floor(x / cellSize) + Math.floor(y / cellSize) * gridW;

    const inBounds = (x: number, y: number) => x >= 0 && x < width && y >= 0 && y < height;

    const isValid = (x: number, y: number): boolean => {
      const gx = Math.floor(x / cellSize);
      const gy = Math.floor(y / cellSize);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || nx >= gridW || ny < 0 || ny >= gridH) continue;
          const pt = grid[nx + ny * gridW];
          if (pt) {
            const ddx = pt[0] - x;
            const ddy = pt[1] - y;
            if (ddx * ddx + ddy * ddy < minSpacing * minSpacing) return false;
          }
        }
      }
      return true;
    };

    // Start with center point
    const startX = width / 2 + (rand() - 0.5) * width * 0.2;
    const startY = height / 2 + (rand() - 0.5) * height * 0.2;
    centers.push([startX, startY]);
    active.push([startX, startY]);
    grid[gridIdx(startX, startY)] = [startX, startY];

    const maxTotal = Math.ceil(width * height / (sphereR * sphereR));
    let iterations = 0;

    while (active.length > 0 && centers.length < maxTotal && iterations < width * height) {
      iterations++;
      const idx = Math.floor(rand() * active.length);
      const [ax, ay] = active[idx];
      let placed = false;

      for (let attempt = 0; attempt < 12; attempt++) {
        const angle = rand() * Math.PI * 2;
        const dist = minSpacing * (1 + rand());
        const nx = ax + Math.cos(angle) * dist;
        const ny = ay + Math.sin(angle) * dist;
        if (!inBounds(nx, ny)) continue;
        if (isValid(nx, ny)) {
          centers.push([nx, ny]);
          active.push([nx, ny]);
          grid[gridIdx(nx, ny)] = [nx, ny];
          placed = true;
          break;
        }
      }

      if (!placed) {
        active.splice(idx, 1);
      }
    }

    // Draw circles as sphere cross-sections with random cut depth
    for (const [cx, cy] of centers) {
      // d = random cut depth 0..R, circle radius = sqrt(R^2 - d^2)
      const d = rand() * sphereR;
      const sliceR = Math.sqrt(Math.max(0, sphereR * sphereR - d * d));
      if (sliceR < 0.5) continue;

      // Color by radius bucket (3 buckets)
      const bucket = Math.floor((sliceR / sphereR) * 3);
      const colorIdx = Math.min(bucket, 2) % fgColors.length;

      ctx.beginPath();
      ctx.arc(cx, cy, sliceR, 0, Math.PI * 2);
      ctx.fillStyle = fgColors[colorIdx];
      ctx.fill();
    }
  },
};
