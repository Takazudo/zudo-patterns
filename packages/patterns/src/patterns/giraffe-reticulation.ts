import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, lighten, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

// Modulatable Params audit (pgen#2190, flow-a):
//   - patchCount   → 'structural' (int step; key contains 'count', heuristic-correct)
//   - channelWidth → 'smooth'     (float step)
//   - relax        → 'structural' (explicit; Lloyd-iteration count, see note)
//   - granularity  → NOT modulatable (see note)
const paramDefs: ParamDef[] = [
  { key: 'patchCount', label: 'Patch Count', type: 'slider', min: 8, max: 90, step: 1, defaultValue: 32 },
  { key: 'channelWidth', label: 'Channel Width', type: 'slider', min: 2, max: 12, step: 0.5, defaultValue: 6 },
  // relax = number of Lloyd relaxation iterations (0–2). Key has no
  // STRUCTURAL_KEY_SUBSTRINGS needle (heuristic → 'stepped'), but each iteration
  // re-relaxes the Voronoi cell geometry, so pin 'structural' for coarse treatment.
  { key: 'relax', label: 'Relaxation', type: 'slider', min: 0, max: 2, step: 1, defaultValue: 1, modulationProfile: 'structural' },
  // Pattern Granularity Refactor (pgen#2113, B-lin): former global zoom, now per-pattern.
  // default 1 = zoom=1 identity (numSeeds = patchCount*g², channelThreshold = channelWidth/g).
  // Not seed-randomized (granularity: true). pgen#2190 flow-a: deliberately NOT
  // modulatable — granularity modulation forces full CPU regen per frame (no
  // GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Channel paleness: how pale the webbing reads. Default 0.7 preserves the
  // hardcoded lighten(bg, 0.7) look. seedRandomize:false = no PRNG shift.
  { key: 'channelPaleness', label: 'Channel Paleness', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.7, advanced: true },
  // Patch warm-tint strength: controls max lerp toward lighten(base, 0.25).
  // Default 0.5 matches the hardcoded rand()*0.5 upper bound.
  { key: 'tintStrength', label: 'Tint Strength', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Giraffe Reticulation — relaxed Voronoi (1–2 Lloyd iterations) producing
 * rounded, evenly sized warm patches separated by thin PALE channels, evoking
 * a giraffe coat's reticulated network.
 */
// scheme-mode: semantic — warm patches from fg pool; pale channels are lightened bg
export const giraffeReticulation: PatternGenerator = {
  name: 'giraffe-reticulation',
  displayName: 'Giraffe Reticulation',
  description: 'Rounded warm coat patches webbed by thin pale channels',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const patchCount = getParam(options, paramDefs, 'patchCount');
    const channelWidth = getParam(options, paramDefs, 'channelWidth');
    const relax = getParam(options, paramDefs, 'relax');
    // Pattern Granularity Refactor (pgen#2113): per-pattern granularity (was options.zoom).
    const granularity = getParam(options, paramDefs, 'granularity');
    const channelPaleness = getParam(options, paramDefs, 'channelPaleness');
    const tintStrength = getParam(options, paramDefs, 'tintStrength');

    const numSeeds = Math.max(6, Math.min(300, Math.floor(patchCount * granularity * granularity)));

    // Initial random seeds.
    const sx: number[] = [];
    const sy: number[] = [];
    for (let i = 0; i < numSeeds; i++) {
      sx.push(rand() * width);
      sy.push(rand() * height);
    }

    // Per-pixel nearest-seed assignment used both for Lloyd relaxation and the
    // final paint. Downsampled accumulation grid keeps relaxation bounded.
    const lloydIters = Math.min(2, Math.max(0, Math.round(relax)));
    const step = Math.max(1, Math.round(Math.min(width, height) / 64));
    for (let iter = 0; iter < lloydIters; iter++) {
      const accX = new Float64Array(numSeeds);
      const accY = new Float64Array(numSeeds);
      const cnt = new Float64Array(numSeeds);
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          let best = 0;
          let bestD = Infinity;
          for (let i = 0; i < numSeeds; i++) {
            const dx = x - sx[i];
            const dy = y - sy[i];
            const d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; best = i; }
          }
          accX[best] += x;
          accY[best] += y;
          cnt[best] += 1;
        }
      }
      for (let i = 0; i < numSeeds; i++) {
        if (cnt[i] > 0) {
          sx[i] = accX[i] / cnt[i];
          sy[i] = accY[i] / cnt[i];
        }
      }
    }

    // Warm patch colors: bias toward the fg pool, nudged warm-light per cell.
    const patchColors: string[] = [];
    for (let i = 0; i < numSeeds; i++) {
      const base = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      patchColors.push(lerpColor(base, lighten(base, 0.25), rand() * tintStrength));
    }
    const patchRgb = patchColors.map((c) => hexToRgb(c));

    const channelColor = lighten(bg, channelPaleness);
    const [chR, chG, chB] = hexToRgb(channelColor);
    const channelThreshold = channelWidth / granularity;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let minDist = Infinity;
        let secondMinDist = Infinity;
        let closestIdx = 0;
        for (let i = 0; i < numSeeds; i++) {
          const dx = x - sx[i];
          const dy = y - sy[i];
          const dist = dx * dx + dy * dy;
          if (dist < minDist) {
            secondMinDist = minDist;
            minDist = dist;
            closestIdx = i;
          } else if (dist < secondMinDist) {
            secondMinDist = dist;
          }
        }

        const idx = (y * width + x) * 4;
        const borderDist = Math.sqrt(secondMinDist) - Math.sqrt(minDist);
        const [r, g, b] = patchRgb[closestIdx];

        if (borderDist < channelThreshold) {
          // Soft pale channel: blend toward channel color at the seam center.
          const t = Math.max(0, borderDist / channelThreshold);
          data[idx] = chR + (r - chR) * t;
          data[idx + 1] = chG + (g - chG) * t;
          data[idx + 2] = chB + (b - chB) * t;
          data[idx + 3] = 255;
        } else {
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
