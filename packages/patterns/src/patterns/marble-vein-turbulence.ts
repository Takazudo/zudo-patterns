import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'veinFreq', label: 'Vein Frequency', type: 'slider', min: 2, max: 16, step: 0.5, defaultValue: 6 },
  { key: 'turbulence', label: 'Vein Turbulence', type: 'slider', min: 0, max: 3, step: 0.1, defaultValue: 1.4 },
  { key: 'veinContrast', label: 'Vein Contrast', type: 'slider', min: 1, max: 8, step: 0.5, defaultValue: 4 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 4 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Marble Vein Turbulence — classic procedural marble: a sine of (coordinate +
 * turbulent noise) carves sharp veins, blended between a base stone tone and a
 * vein tone for a polished-marble look.
 */
// scheme-mode: minimal-2 — base stone + vein color from fg pool
export const marbleVeinTurbulence: PatternGenerator = {
  name: 'marble-vein-turbulence',
  displayName: 'Marble Vein Turbulence',
  description: 'Turbulence-displaced sine veins over a stone base, marble style',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const veinFreq = getParam(options, paramDefs, 'veinFreq');
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const veinContrast = getParam(options, paramDefs, 'veinContrast');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const stone = fgColors[0];
    const vein = fgColors[1 % fgColors.length];
    const [sr, sg, sb] = hexToRgb(stone);
    const [vr, vg, vb] = hexToRgb(vein);

    const minDim = Math.min(width, height);
    const scale = (1 / minDim) * granularity;
    const noiseScale = (3 / minDim) * granularity;

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const cx = (x - width / 2);
        const cy = (y - height / 2);
        const turb = fbm(noise, cx * noiseScale + ox, cy * noiseScale + oy, octaves) * turbulence;
        const s = Math.sin((cx * scale + turb) * veinFreq);
        // Sharpen the band into thin veins.
        let t = Math.pow((s + 1) / 2, veinContrast);
        if (t > 1) t = 1;
        const r = Math.round(sr + (vr - sr) * t);
        const g = Math.round(sg + (vg - sg) * t);
        const b = Math.round(sb + (vb - sb) * t);
        for (let dy = 0; dy < cell && y + dy < height; dy++) {
          let p = ((y + dy) * width + x) * 4;
          for (let dx = 0; dx < cell && x + dx < width; dx++) {
            data[p] = r;
            data[p + 1] = g;
            data[p + 2] = b;
            data[p + 3] = 255;
            p += 4;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
