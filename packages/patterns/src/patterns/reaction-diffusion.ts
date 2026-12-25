import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { lerpColor } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// feedRate/killRate → smooth (float). iterations → explicit 'structural': it is a
// simulation-step COUNT that re-runs/re-seeds the whole field, but the key
// "iterations" carries no STRUCTURAL_KEY_SUBSTRINGS needle, so the heuristic would
// mis-classify it as 'stepped'. gridSize → stepped (int; A-type granularity LABEL but
// no `granularity` flag, so NOT 'granularity').
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'feedRate', label: 'Feed Rate', min: 0.01, max: 0.08, step: 0.001, defaultValue: 0.046 },
  { type: 'slider', key: 'killRate', label: 'Kill Rate', min: 0.03, max: 0.08, step: 0.001, defaultValue: 0.063 },
  { type: 'slider', key: 'iterations', label: 'Iterations', min: 500, max: 5000, step: 100, defaultValue: 2500, modulationProfile: 'structural' },
  { type: 'slider', key: 'gridSize', label: 'Grid Size (Granularity)', min: 40, max: 120, step: 5, defaultValue: 100 },
  // [rng-scalar] Number of initial chemical-B seed blobs (3..7) (pgen#2460).
  { type: 'slider', key: 'numSeeds', label: 'Seed Blobs', min: 1, max: 12, step: 1, defaultValue: 5, advanced: true },
  // [hardcoded-const] Diffusion rate dB (dA/dB ratio shapes Turing patterns) (pgen#2460).
  { type: 'slider', key: 'dBRate', label: 'Diffusion Rate B', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.5, advanced: true },
  // [hardcoded-const] Background cutoff threshold (bVal < bgThreshold → bg color) (pgen#2460).
  { type: 'slider', key: 'bgThreshold', label: 'BG Threshold', min: 0, max: 0.2, step: 0.01, defaultValue: 0.05, advanced: true },
];

/**
 * Gray-Scott reaction-diffusion simulation.
 * Creates organic spots, stripes, and maze-like Turing patterns
 * by simulating two chemical species reacting and diffusing on a grid.
 */
// scheme-mode: semantic — bg + diffusion-product colors from fg pool
export const reactionDiffusion: PatternGenerator = {
  name: 'reaction-diffusion',
  displayName: 'Reaction Diffusion',
  description: 'Gray-Scott reaction-diffusion — organic spots, stripes, and Turing patterns',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Grid size — cap at 120 to prevent performance issues at high granularity
    const baseGridSize = getParam(options, paramDefs, 'gridSize');
    const gridW = Math.min(120, Math.round(baseGridSize));
    const gridH = Math.min(120, Math.round(baseGridSize));

    // Gray-Scott parameters — chosen for interesting patterns
    const feed = getParam(options, paramDefs, 'feedRate');
    const kill = getParam(options, paramDefs, 'killRate');
    const dA = 1.0;
    const dB = getParam(options, paramDefs, 'dBRate'); // hardcoded 0.5 (pgen#2460: exposed)
    const dt = 1.0;

    // Initialize grids (use let for swapping)
    const size = gridW * gridH;
    let a = new Float32Array(size).fill(1);
    let b = new Float32Array(size).fill(0);
    let nextA = new Float32Array(size);
    let nextB = new Float32Array(size);

    // Number of initial seed blobs (pgen#2460: exposed as seedRandomize:true slider).
    const numSeeds = Math.round(getParam(options, paramDefs, 'numSeeds'));
    for (let s = 0; s < numSeeds; s++) {
      const sx = Math.floor(rand() * gridW);
      const sy = Math.floor(rand() * gridH);
      const radius = 2 + Math.floor(rand() * 3);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy <= radius * radius) {
            const nx = wrapIndex(sx + dx, gridW);
            const ny = wrapIndex(sy + dy, gridH);
            b[ny * gridW + nx] = 1;
          }
        }
      }
    }

    // Run simulation
    const iterations = getParam(options, paramDefs, 'iterations');
    for (let iter = 0; iter < iterations; iter++) {
      for (let y = 0; y < gridH; y++) {
        for (let x = 0; x < gridW; x++) {
          const idx = y * gridW + x;
          const xm = wrapIndex(x - 1, gridW);
          const xp = (x + 1) % gridW;
          const ym = wrapIndex(y - 1, gridH);
          const yp = (y + 1) % gridH;

          // Laplacian (5-point stencil)
          const lapA = a[y * gridW + xm] + a[y * gridW + xp] +
                       a[ym * gridW + x] + a[yp * gridW + x] -
                       4 * a[idx];
          const lapB = b[y * gridW + xm] + b[y * gridW + xp] +
                       b[ym * gridW + x] + b[yp * gridW + x] -
                       4 * b[idx];

          const aVal = a[idx];
          const bVal = b[idx];
          const abb = aVal * bVal * bVal;

          nextA[idx] = aVal + (dA * lapA - abb + feed * (1 - aVal)) * dt;
          nextB[idx] = bVal + (dB * lapB + abb - (kill + feed) * bVal) * dt;

          // Clamp
          nextA[idx] = Math.max(0, Math.min(1, nextA[idx]));
          nextB[idx] = Math.max(0, Math.min(1, nextB[idx]));
        }
      }
      // Swap references instead of copying
      [a, nextA] = [nextA, a];
      [b, nextB] = [nextB, b];
    }

    // Render: map concentration of B to colors
    const cellW = width / gridW;
    const cellH = height / gridH;
    // Background cutoff (pgen#2460: exposed slider, was hardcoded 0.05).
    const bgThreshold = getParam(options, paramDefs, 'bgThreshold');

    for (let y = 0; y < gridH; y++) {
      for (let x = 0; x < gridW; x++) {
        const bVal = b[y * gridW + x];
        // Map bVal to palette index
        const colorIdx = Math.min(
          fgColors.length - 1,
          Math.floor(bVal * fgColors.length),
        );
        const t = (bVal * fgColors.length) - colorIdx;
        const nextIdx = Math.min(fgColors.length - 1, colorIdx + 1);

        // Interpolate between adjacent palette colors
        if (bVal < bgThreshold) {
          ctx.fillStyle = bg;
        } else {
          ctx.fillStyle = lerpColor(fgColors[colorIdx], fgColors[nextIdx], t);
        }

        ctx.fillRect(
          Math.floor(x * cellW),
          Math.floor(y * cellH),
          Math.ceil(cellW) + 1,
          Math.ceil(cellH) + 1,
        );
      }
    }
  },
};
