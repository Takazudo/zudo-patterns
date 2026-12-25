import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 5, max: 24, step: 1, defaultValue: 11 },
  { key: 'offsetX', label: 'Misregister X', type: 'slider', min: 0, max: 12, step: 0.5, defaultValue: 3.5, advanced: true },
  { key: 'offsetY', label: 'Misregister Y', type: 'slider', min: 0, max: 12, step: 0.5, defaultValue: 2, advanced: true },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75, advanced: true },
  granularityParam(),
];

/**
 * Risograph Misregistration — two halftone-dot layers (two spot inks) deliberately
 * printed slightly out of alignment, the signature look of cheap riso/screen
 * printing. Each layer samples its own tonal field; the misregister offset shifts
 * the second ink, so the overlap and fringing read as that off-register glow.
 */
// scheme-mode: semantic — bg paper + two spot inks from fg pool
export const risoMisregistration: PatternGenerator = {
  name: 'riso-misregistration',
  displayName: 'Riso Misregistration',
  description: 'Two spot-ink halftone layers printed deliberately out of alignment',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const offX = getParam(options, paramDefs, 'offsetX') / granularity;
    const offY = getParam(options, paramDefs, 'offsetY') / granularity;
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.007 * granularity;

    const inkA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const inkB = fgColors[(Math.floor(rand() * fgColors.length) + 1) % fgColors.length];
    const maxRadius = spacing * 0.5;

    const layers = [
      { ink: inkA, dx: 0, dy: 0, seed: 0 },
      { ink: inkB, dx: offX, dy: offY, seed: 137 },
    ];

    const cols = Math.ceil(width / spacing) + 4;
    const rows = Math.ceil(height / spacing) + 4;

    // Unconditional non-empty guard.
    {
      const [r, g, b] = hexToRgb(inkA);
      ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, Math.max(0.6, maxRadius), 0, Math.PI * 2);
      ctx.fill();
    }

    for (const layer of layers) {
      const [r, g, b] = hexToRgb(layer.ink);
      ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const cx = col * spacing + layer.dx;
          const cy = row * spacing + layer.dy;
          if (cx < -maxRadius || cx > width + maxRadius || cy < -maxRadius || cy > height + maxRadius) continue;

          const tone = (fbm(noise, cx * noiseScale + layer.seed, cy * noiseScale + layer.seed, noiseOctaves) + 1) / 2;
          const radius = maxRadius * tone;
          if (radius < 0.3) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
