import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  setupPatternRender,
  granularityParam,
  centeredGridOrigin,
  centeredCoord,
} from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 5,
    max: 40,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'blurAmount',
    label: 'Blur Amount',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.4,
  },
  {
    key: 'diamondHeight',
    label: 'Diamond Height',
    type: 'slider',
    min: 1,
    max: 5,
    step: 0.1,
    defaultValue: 2.5,
  },
  // Pattern Granularity Refactor (pgen#2095): B-type — new dedicated granularity slider via M1.
  // Replaces options.zoom: bandWidth /= granularity and noiseScale *= granularity.
  // granularity: true — skipped BEFORE rand() in randomizeDefaults/getEffectiveParams (zero rand consumption).
  granularityParam(),
  {
    // Number of band colors sliced from the shuffled fg pool. Hardcoded at 4 (ikat.ts:80).
    key: 'bandColorCount',
    label: 'Band Color Count',
    type: 'slider',
    min: 1,
    max: 7,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
  {
    // Base noise frequency controlling dye-bleed texture scale. Hardcoded at 0.015 (ikat.ts:75).
    key: 'noiseFrequency',
    label: 'Noise Frequency',
    type: 'slider',
    min: 0.002,
    max: 0.05,
    step: 0.001,
    defaultValue: 0.015,
    advanced: true,
  },
  {
    // Diamond motif fill opacity. Hardcoded at 0.5 (ikat.ts:118).
    key: 'diamondOpacity',
    label: 'Diamond Opacity',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
    advanced: true,
  },
  {
    // Woven-texture thread line spacing in pixels. Hardcoded at 4px (ikat.ts:169).
    key: 'threadSpacing',
    label: 'Thread Spacing',
    type: 'slider',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
    advanced: true,
  },
];

/**
 * Ikat-inspired pattern with intentionally blurred/offset edges
 * simulating dye bleeding in woven textiles.
 *
 * Creates a base diamond/stripe geometric pattern, then uses noise
 * to displace edges, producing the characteristic ikat fuzzing where
 * colors bleed into each other.
 */
// scheme-mode: semantic — bg + woven band colors from fg pool
export const ikat: PatternGenerator = {
  name: 'ikat',
  displayName: 'Ikat',
  description: 'Woven-textile bands and motifs with feathery, blurred edges that mimic the soft dye-bleed of traditional ikat fabric',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    const granularity = getParam(options, paramDefs, 'granularity');
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Pattern parameters
    const baseBandWidth = Math.max(width, height) / getParam(options, paramDefs, 'bandWidth');
    const bandWidth = baseBandWidth / granularity;
    const diamondHeight = bandWidth * getParam(options, paramDefs, 'diamondHeight');

    // Noise parameters for edge displacement
    const noiseFrequency = getParam(options, paramDefs, 'noiseFrequency');
    const displacementAmount = bandWidth * getParam(options, paramDefs, 'blurAmount');

    // Center-root the granularity-folded noise lattice (anchor the zoom about the
    // canvas center, not the top-left). centeredCoord works in normalised
    // (px/minDim) space; the pre-granularity scale is noiseFrequency*minDim, and
    // the lattice is sampled at several frequency multipliers (×1, ×0.5, ×2). At
    // granularity=1 each centeredCoord output equals px*noiseScale*m (identity-at-1).
    const minDim = Math.min(width, height);
    const noiseBaseScale = noiseFrequency * minDim; // ×1
    const noiseBaseScaleHalf = noiseBaseScale * 0.5; // ×0.5
    const noiseBaseScaleDouble = noiseBaseScale * 2; // ×2

    const bandColorCount = Math.round(getParam(options, paramDefs, 'bandColorCount'));
    const diamondOpacity = getParam(options, paramDefs, 'diamondOpacity');
    const threadSpacing = getParam(options, paramDefs, 'threadSpacing');

    // Choose colors for bands
    const shuffled = shuffleArray(fgColors, rand);
    const bandColors = shuffled.slice(0, Math.min(bandColorCount, shuffled.length));

    // Draw vertical bands with noise-displaced edges
    const totalBandWidth = bandWidth * bandColors.length * 2;
    // Anchor the ikat band tile phase about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { ox } = centeredGridOrigin(width, height, totalBandWidth);
    const numRepeats = Math.ceil(width / totalBandWidth) + 2;

    for (let repeat = -1; repeat < numRepeats; repeat++) {
      const baseX = repeat * totalBandWidth + ox;

      for (let b = 0; b < bandColors.length; b++) {
        const color = bandColors[b];
        const stripX = baseX + b * bandWidth * 2;

        // Draw the band row by row with noise displacement
        for (let y = 0; y < height; y += 2) {
          // Center-rooted lattice points. The +100px x-offset stays a pre-scale
          // pixel offset (recenter the offset point directly).
          const c1 = centeredCoord(stripX, y, width, height, minDim, noiseBaseScale, granularity);
          const c1b = centeredCoord(stripX + 100, y, width, height, minDim, noiseBaseScale, granularity);
          const cHalf = centeredCoord(stripX, y, width, height, minDim, noiseBaseScaleHalf, granularity);

          // Noise-based horizontal displacement
          const dx = noise(c1.wx, c1.wy) * displacementAmount;

          const x0 = stripX + dx;
          const bw = bandWidth + noise(c1b.wx, c1b.wy) * displacementAmount * 0.5;

          ctx.fillStyle = withAlpha(color, 0.7 + noise(cHalf.wx, cHalf.wy) * 0.2);
          ctx.fillRect(x0, y, bw, 3);
        }
      }
    }

    // Overlay diamond/lozenge motifs (characteristic ikat pattern)
    const diamondCols = Math.ceil(width / (bandWidth * 4)) + 2;
    const diamondRows = Math.ceil(height / diamondHeight) + 2;
    const accentColor = bandColors.length > 1 ? bandColors[bandColors.length - 1] : fgColors[0];

    for (let row = -1; row < diamondRows; row++) {
      for (let col = -1; col < diamondCols; col++) {
        const cx = col * bandWidth * 4 + (row % 2 === 0 ? 0 : bandWidth * 2);
        const cy = row * diamondHeight;

        // Draw diamond with noisy edges
        ctx.fillStyle = withAlpha(accentColor, diamondOpacity);
        ctx.beginPath();

        const steps = 32;
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          let dx: number, dy: number;

          if (t <= 0.25) {
            // Top to right
            const s = t / 0.25;
            dx = s * bandWidth * 1.5;
            dy = -diamondHeight / 2 + s * diamondHeight / 2;
          } else if (t <= 0.5) {
            // Right to bottom
            const s = (t - 0.25) / 0.25;
            dx = (1 - s) * bandWidth * 1.5;
            dy = s * diamondHeight / 2;
          } else if (t <= 0.75) {
            // Bottom to left
            const s = (t - 0.5) / 0.25;
            dx = -s * bandWidth * 1.5;
            dy = (1 - s) * diamondHeight / 2;
          } else {
            // Left to top
            const s = (t - 0.75) / 0.25;
            dx = -(1 - s) * bandWidth * 1.5;
            dy = -s * diamondHeight / 2;
          }

          // Apply noise displacement for ikat blur effect (×2 frequency lattice,
          // center-rooted). The +50px offset stays a pre-scale pixel offset.
          const cd = centeredCoord(cx + dx, cy + dy, width, height, minDim, noiseBaseScaleDouble, granularity);
          const cd50 = centeredCoord(cx + dx + 50, cy + dy + 50, width, height, minDim, noiseBaseScaleDouble, granularity);
          const noiseDisp = noise(cd.wx, cd.wy) * displacementAmount * 0.6;

          const px = cx + dx + noiseDisp;
          const py = cy + dy + noise(cd50.wx, cd50.wy) * displacementAmount * 0.3;

          if (i === 0) {
            ctx.moveTo(px, py);
          } else {
            ctx.lineTo(px, py);
          }
        }

        ctx.closePath();
        ctx.fill();
      }
    }

    // Add subtle horizontal thread lines for woven texture
    ctx.strokeStyle = withAlpha(bg, 0.1);
    ctx.lineWidth = 1;
    for (let y = 0; y < height; y += threadSpacing) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
  },
};
