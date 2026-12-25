import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — dotSpacing → stepped (int, no count needle),
// noiseScale/jitter → smooth, granularity → granularity.
const paramDefs: ParamDef[] = [
  {
    key: 'dotSpacing',
    label: 'Dot Spacing',
    type: 'slider',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'noiseScale',
    label: 'Noise Scale',
    type: 'slider',
    min: 0.001,
    max: 0.02,
    step: 0.001,
    defaultValue: 0.005,
  },
  {
    key: 'jitter',
    label: 'Jitter',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Pattern Granularity Refactor (pgen#2095/B4 B-lin): replaces global zoom (spacing/zoom + noiseScale*zoom).
  // Modulatable per pgen#2185 carve-out (profile 'granularity'): EXPENSIVE full-CPU regen per frame; use sparingly.
  granularityParam(),
  // Exposed hidden params (pgen#2461): color rotation, min/max dot size ratios.
  colorOffsetParam(),
  // Max dot radius as fraction of spacing (was hardcoded 0.45). seedRandomize:false keeps default.
  { key: 'maxDotRatio', label: 'Max Dot Size', type: 'slider', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.45, advanced: true },
  // Min dot radius as fraction of spacing (was hardcoded 0.08). seedRandomize:false keeps default.
  { key: 'minDotRatio', label: 'Min Dot Size', type: 'slider', min: 0, max: 0.3, step: 0.01, defaultValue: 0.08, advanced: true },
];

/**
 * Weighted Voronoi stippling / dot-matrix effect.
 * Uses noise to create a density field and places dots of varying size
 * proportional to local density, creating a pointillist art effect.
 */
// scheme-mode: semantic — bg + stipple-dot colors from fg pool
export const stipple: PatternGenerator = {
  name: 'stipple',
  displayName: 'Stipple',
  description: 'Pointillist dot-matrix pattern with noise-driven density variation',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const maxDotRatio = getParam(options, paramDefs, 'maxDotRatio');
    const minDotRatio = getParam(options, paramDefs, 'minDotRatio');

    // Grid spacing for dot placement
    const baseSpacing = getParam(options, paramDefs, 'dotSpacing');
    const spacing = baseSpacing / granularity;
    const maxRadius = spacing * maxDotRatio;
    const minRadius = spacing * minDotRatio;

    // Noise scale for the density field. The density/color sample coords are
    // re-rooted about the canvas center via centeredCoord so the noise field
    // zooms from the center, not the top-left corner (the grid lattice itself is
    // already centered via centeredGridOrigin — this is a hybrid). The
    // pixel-space frequency is expressed as a per-minDim baseScale for the
    // helper. At granularity === 1 we run the ORIGINAL x*noiseScale expressions
    // verbatim so the default render stays byte-identical (centeredCoord's
    // float32 fround path drifts ~1e-7 off the float64 sample; no GPU twin here).
    const noiseScaleBase = getParam(options, paramDefs, 'noiseScale');
    const noiseScale = noiseScaleBase * granularity;
    const granularity1 = granularity === 1;
    const minDim = Math.min(width, height);
    const densityBaseScale = noiseScaleBase * minDim;
    const colorBaseScale = noiseScaleBase * 2 * minDim;

    // Jitter factor
    const jitter = getParam(options, paramDefs, 'jitter');

    // Center the dot lattice so granularity scales symmetrically from the canvas
    // center (centeredGridOrigin returns zero offset at granularity=1 — identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, spacing);

    // Place dots on a jittered grid
    const cols = Math.ceil(width / spacing) + 3;
    const rows = Math.ceil(height / spacing) + 3;

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        // Grid position with jitter, offset from centered origin
        const x = col * spacing + ox + (rand() - 0.5) * spacing * jitter;
        const y = row * spacing + oy + (rand() - 0.5) * spacing * jitter;

        if (x < -maxRadius || x > width + maxRadius ||
            y < -maxRadius || y > height + maxRadius) continue;

        // Sample density from noise field, re-rooted about the canvas center.
        let dwx: number, dwy: number;
        if (granularity1) {
          dwx = x * noiseScale;
          dwy = y * noiseScale;
        } else {
          const { wx, wy } = centeredCoord(x, y, width, height, minDim, densityBaseScale, granularity);
          dwx = wx;
          dwy = wy;
        }
        const noiseVal = fbm(noise, dwx, dwy, 4);
        const density = (noiseVal + 1) / 2; // Normalize to 0-1

        // Map density to dot radius
        const radius = minRadius + density * (maxRadius - minRadius);

        // Skip very small dots
        if (radius < 0.5) continue;

        // Pick color based on position in noise field using a second noise sample.
        // colorOffset shifts the palette so the seed-randomized starting hue varies.
        // Color sample uses double frequency (colorBaseScale) and a
        // granularity-INDEPENDENT +100 seed offset added to the recentered coord.
        let cwx: number, cwy: number;
        if (granularity1) {
          cwx = x * noiseScale * 2;
          cwy = y * noiseScale * 2;
        } else {
          const c = centeredCoord(x, y, width, height, minDim, colorBaseScale, granularity);
          cwx = c.wx;
          cwy = c.wy;
        }
        const colorNoise = fbm(
          noise,
          cwx + 100,
          cwy + 100,
          2,
        );
        const colorIdx = (Math.floor(
          ((colorNoise + 1) / 2) * fgColors.length,
        ) + colorOffset) % fgColors.length;
        const color = fgColors[Math.min(colorIdx, fgColors.length - 1)];

        // Draw dot
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
