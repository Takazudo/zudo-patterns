import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'ringFrequency', label: 'Ring Frequency', type: 'slider', min: 10, max: 60, step: 1, defaultValue: 28 },
  { key: 'warp', label: 'Grain Warp', type: 'slider', min: 0, max: 40, step: 1, defaultValue: 16 },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Wood Grain (Fine) — fine concentric wood-grain rings warped by noise.
 *
 * Computes distance from an off-canvas ring center, perturbs it with fbm, then
 * takes the fractional part of a high-frequency ring function to make tight
 * grain lines blended between two fg colors.
 */
// scheme-mode: semantic — bg + wood grain colors from fg pool
export const woodGrainFine: PatternGenerator = {
  name: 'wood-grain-fine',
  displayName: 'Wood Grain (Fine)',
  description: 'Fine concentric wood-grain rings warped by turbulent noise',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noise = createNoise2D(rand);
    const ringFrequency = getParam(options, paramDefs, 'ringFrequency');
    const warp = getParam(options, paramDefs, 'warp');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Ring center placed off one edge so we see arcs, not full circles.
    const cx = -width * (0.3 + rand() * 0.4);
    const cy = height * (0.2 + rand() * 0.6);
    const lightPick = colorOffset % fgColors.length;
    const darkPick = (colorOffset + 1) % fgColors.length;

    const baseNoiseScale = 0.01;
    const noiseScale = baseNoiseScale * granularity;
    // Separate center for the granularity root (distinct from the cx/cy ring pivot).
    const gcx = width / 2;
    const gcy = height / 2;
    const ringScale = (ringFrequency / Math.max(width, height)) / granularity;

    const parsedBg = hexToRgb(bg);
    const light = hexToRgb(fgColors[lightPick % fgColors.length]);
    const dark = hexToRgb(fgColors[darkPick % fgColors.length]);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const step = Math.max(1, Math.round(Math.min(width, height) / 500));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        // Anchor granularity about the canvas center (identity at granularity=1).
        const w =
          fbm(
            noise,
            (x - gcx) * noiseScale + gcx * baseNoiseScale,
            (y - gcy) * noiseScale + gcy * baseNoiseScale,
            4,
            2,
            0.5,
          ) * warp;
        const ring = (dist + w) * ringScale;
        // Fractional ring position → sharp grain via triangle wave.
        const f = ring - Math.floor(ring);
        const tri = 1 - Math.abs(f * 2 - 1);
        const t = Math.pow(tri, 1.6);
        // Blend bg→light for body, dark for grain crests.
        const base0 = parsedBg[0] + (light[0] - parsedBg[0]) * 0.5;
        const base1 = parsedBg[1] + (light[1] - parsedBg[1]) * 0.5;
        const base2 = parsedBg[2] + (light[2] - parsedBg[2]) * 0.5;
        const r = Math.round(base0 + (dark[0] - base0) * t);
        const g = Math.round(base1 + (dark[1] - base1) * t);
        const b = Math.round(base2 + (dark[2] - base2) * t);

        for (let ddy = 0; ddy < step && y + ddy < height; ddy++) {
          for (let ddx = 0; ddx < step && x + ddx < width; ddx++) {
            const idx = ((y + ddy) * width + (x + ddx)) * 4;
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
