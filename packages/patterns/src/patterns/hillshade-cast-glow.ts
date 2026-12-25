import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.003, max: 0.02, step: 0.001, defaultValue: 0.007 },
  { key: 'sunAzimuth', label: 'Sun Azimuth', type: 'slider', min: 0, max: 360, step: 15, defaultValue: 315 },
  { key: 'reliefStrength', label: 'Relief Strength', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 4 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
];

/**
 * Hillshade Cast Glow — continuous-tone hillshade: an fbm height field lit by a
 * directional sun. Lit slopes glow toward a bright fg color, shaded slopes fall
 * toward the background, giving smooth shaded-relief terrain.
 */
// scheme-mode: semantic — bg = shadow, lit slopes from fg pool
export const hillshadeCastGlow: PatternGenerator = {
  name: 'hillshade-cast-glow',
  displayName: 'Hillshade Cast Glow',
  description: 'Directional shaded-relief terrain with glowing lit slopes',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    const sunAzimuth = (getParam(options, paramDefs, 'sunAzimuth') * Math.PI) / 180;
    const reliefStrength = getParam(options, paramDefs, 'reliefStrength');
    const octaves = getParam(options, paramDefs, 'octaves');

    const offsetX = rand() * 1000;
    const offsetY = rand() * 1000;
    const litColor = fgColors[Math.floor(rand() * fgColors.length)];
    const sx = Math.cos(sunAzimuth);
    const sy = Math.sin(sunAzimuth);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const h = (x: number, y: number) => fbm(noise, (x + offsetX) * noiseScale, (y + offsetY) * noiseScale, octaves);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dx = (h(x + 1, y) - h(x - 1, y)) * reliefStrength;
        const dy = (h(x, y + 1) - h(x, y - 1)) * reliefStrength;
        // Lambert-ish illumination: dot of slope with sun vector.
        let shade = 0.5 - (dx * sx + dy * sy) * 0.5;
        shade = Math.max(0, Math.min(1, shade));
        const c = lerpColor(bg, litColor, shade);
        const [r, g, b] = hexToRgb(c);
        const idx = (y * width + x) * 4;
        data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);
  },
};
