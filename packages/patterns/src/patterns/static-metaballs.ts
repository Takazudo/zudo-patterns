import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, rgbToHex } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'blobCount',
    label: 'Blob Count',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'threshold',
    label: 'Threshold',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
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
 * Static Metaballs — A frozen field of merging metaballs, soft circular charges
 * blending into smooth gooey lobes wherever their influence overlaps.
 */
// scheme-mode: semantic
export const staticMetaballs: PatternGenerator = {
  name: 'static-metaballs',
  displayName: 'Static Metaball Blobs',
  description: 'A frozen field of merging metaballs, soft circular charges blending into smooth gooey lobes wherever their influence overlaps, captured as one still gradient mass.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const blobCount = Math.round(getParam(options, paramDefs, 'blobCount'));
    const threshold = getParam(options, paramDefs, 'threshold');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Blob radius scales with granularity
    const baseRadius = (Math.min(width, height) * 0.18) / granularity;

    // Place blobs
    const blobs: { x: number; y: number; r: number; colorIdx: number }[] = [];
    for (let i = 0; i < blobCount; i++) {
      blobs.push({
        x: rand() * width,
        y: rand() * height,
        r: baseRadius * (0.5 + rand() * 1.0),
        colorIdx: Math.floor(rand() * fgColors.length),
      });
    }

    // Use ImageData for pixel-level metaball rendering
    const step = Math.max(1, Math.round(Math.min(width, height) / 128));
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Pre-parse colors
    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.map((c) => hexToRgb(c));

    for (let py = 0; py < height; py += step) {
      for (let px = 0; px < width; px += step) {
        // Compute metaball field: sum of (r^2 / dist^2) per blob
        let totalField = 0;
        // Also track which blob contributes most (for color)
        let maxContrib = 0;
        let dominantColorIdx = 0;

        for (let bi = 0; bi < blobs.length; bi++) {
          const { x, y, r, colorIdx } = blobs[bi];
          const dx = px - x;
          const dy = py - y;
          const dist2 = dx * dx + dy * dy + 1;
          const contrib = (r * r) / dist2;
          totalField += contrib;
          if (contrib > maxContrib) {
            maxContrib = contrib;
            dominantColorIdx = colorIdx;
          }
        }

        let r: number, g: number, b: number;
        if (totalField >= threshold) {
          // Inside metaball — use dominant blob color
          const fg = parsedFg[dominantColorIdx % parsedFg.length];
          r = fg[0];
          g = fg[1];
          b = fg[2];
        } else if (totalField >= threshold * 0.6) {
          // Soft fringe — blend between bg and fg
          const t = (totalField - threshold * 0.6) / (threshold * 0.4);
          const fg = parsedFg[dominantColorIdx % parsedFg.length];
          r = Math.round(parsedBg[0] * (1 - t) + fg[0] * t);
          g = Math.round(parsedBg[1] * (1 - t) + fg[1] * t);
          b = Math.round(parsedBg[2] * (1 - t) + fg[2] * t);
        } else {
          r = parsedBg[0];
          g = parsedBg[1];
          b = parsedBg[2];
        }

        // Fill step block
        for (let dy = 0; dy < step && py + dy < height; dy++) {
          for (let dx = 0; dx < step && px + dx < width; dx++) {
            const idx = ((py + dy) * width + (px + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
