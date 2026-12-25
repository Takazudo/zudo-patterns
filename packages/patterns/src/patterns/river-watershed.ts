import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
];

// scheme-mode: minimal-2
export const riverWatershed: PatternGenerator = {
  name: 'river-watershed',
  displayName: 'River Watershed',
  description:
    'A dendritic river network draining a basin, tributaries branching upstream from a trunk channel into the fractal tree of a topographic drainage map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);

    const color = fgColors[0];
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const size = Math.min(width, height);
    // Branch density driven by granularity
    const maxBranches = Math.max(4, Math.round(8 * granularity));
    // Pre-granularity noise frequency; granularity folds in via centeredCoord
    // (baseFreq * granularity) anchored about the canvas center.
    const baseFreq = 1.5;

    // Step size for path integration
    const stepSize = size * 0.012;

    const freq = baseFreq * granularity;

    // Get noise gradient direction at a point (downhill = follow gradient).
    // The granularity-folded sample coord is recentered about the canvas center
    // via centeredCoord so the height field zooms from the center, not the
    // top-left corner. The eps gradient-probe offset is added in lattice units
    // (eps/size * freq) to the recentered base coord. At granularity === 1 we
    // run the ORIGINAL top-left expression verbatim so the default render stays
    // byte-identical to before the fix — the helper's float32 fround path drifts
    // ~1e-7 off the original float64 sample, and this pattern has no GPU twin so
    // float32 parity is irrelevant here.
    const gradDir = (x: number, y: number): [number, number] => {
      const eps = stepSize * 0.5;
      let hL: number, hR: number, hD: number, hU: number;
      if (granularity === 1) {
        const nx = x / size;
        const ny = y / size;
        hL = fbm(noise, (nx - eps / size) * freq, ny * freq, 3);
        hR = fbm(noise, (nx + eps / size) * freq, ny * freq, 3);
        hD = fbm(noise, nx * freq, (ny - eps / size) * freq, 3);
        hU = fbm(noise, nx * freq, (ny + eps / size) * freq, 3);
      } else {
        const { wx, wy } = centeredCoord(x, y, width, height, size, baseFreq, granularity);
        const epsLattice = (eps / size) * freq;
        hL = fbm(noise, wx - epsLattice, wy, 3);
        hR = fbm(noise, wx + epsLattice, wy, 3);
        hD = fbm(noise, wx, wy - epsLattice, 3);
        hU = fbm(noise, wx, wy + epsLattice, 3);
      }
      // Gradient direction (downhill)
      const dx = hL - hR;
      const dy = hD - hU;
      const len = Math.sqrt(dx * dx + dy * dy) || 1;
      return [dx / len, dy / len];
    };

    // Draw a river branch starting at (sx, sy) with given order (controls width)
    const drawBranch = (sx: number, sy: number, order: number, maxSteps: number): void => {
      const lineWidth = Math.max(0.5, (order + 1) * 0.8 * (size / 200));
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(sx, sy);

      let cx = sx;
      let cy = sy;

      for (let step = 0; step < maxSteps; step++) {
        const [dx, dy] = gradDir(cx, cy);
        cx += dx * stepSize;
        cy += dy * stepSize;

        // Small random jitter for natural look — always consume rand
        const jitter = rand() - 0.5;
        cx += jitter * stepSize * 0.3;
        cy += (rand() - 0.5) * stepSize * 0.3;

        ctx.lineTo(cx, cy);

        // Exit if off canvas
        if (cx < -size * 0.1 || cx > width + size * 0.1 || cy < -size * 0.1 || cy > height + size * 0.1) break;
      }
      ctx.stroke();
    };

    // Main trunk starts from top area, flows down
    const trunkX = width * (0.3 + rand() * 0.4);
    const trunkY = height * (0.05 + rand() * 0.1);
    const trunkSteps = Math.round(height / stepSize);

    drawBranch(trunkX, trunkY, 3, trunkSteps);

    // Add branches
    for (let b = 0; b < maxBranches; b++) {
      const bx = width * rand();
      const by = height * rand();
      const order = Math.floor(rand() * 2); // 0 or 1 order (thinner)
      const steps = Math.round((0.3 + rand() * 0.4) * trunkSteps);
      drawBranch(bx, by, order, steps);
    }
  },
};
