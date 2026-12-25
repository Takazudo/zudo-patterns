import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'ringFreq', label: 'Ring Frequency', type: 'slider', min: 4, max: 30, step: 1, defaultValue: 14 },
  { key: 'warp', label: 'Grain Warp', type: 'slider', min: 0, max: 2, step: 0.05, defaultValue: 0.6 },
  { key: 'ringContrast', label: 'Ring Contrast', type: 'slider', min: 1, max: 6, step: 0.5, defaultValue: 2.5 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Wood-Grain Rings — concentric growth rings around an off-canvas pith, the radius
 * perturbed by fbm so the rings wobble like real timber grain.
 */
// scheme-mode: minimal-2 — wood base + ring (latewood) color from fg pool
export const woodGrainRings: PatternGenerator = {
  name: 'wood-grain-rings',
  displayName: 'Wood-Grain Rings',
  description: 'Noise-perturbed concentric growth rings, timber grain',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const ringFreq = getParam(options, paramDefs, 'ringFreq');
    const warp = getParam(options, paramDefs, 'warp');
    const ringContrast = getParam(options, paramDefs, 'ringContrast');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    // Pith well outside the canvas so rings read as gentle arcs.
    const pithX = -width * (0.4 + rand() * 0.6);
    const pithY = height * (rand() * 1.4 - 0.2);

    const base = fgColors[0];
    const late = fgColors[1 % fgColors.length];
    const [br, bg, bb] = hexToRgb(base);
    const [lr, lg, lb] = hexToRgb(late);

    const minDim = Math.min(width, height);
    const noiseScale = (4 / minDim) * granularity;
    const ringScale = (ringFreq / minDim) * granularity;

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const dx = x - pithX;
        const dy = y - pithY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const w = fbm(noise, x * noiseScale + ox, y * noiseScale + oy, octaves) * warp * minDim * 0.1;
        const s = Math.sin((dist + w) * ringScale);
        let t = Math.pow((s + 1) / 2, ringContrast);
        if (t > 1) t = 1;
        const r = Math.round(br + (lr - br) * t);
        const g = Math.round(bg + (lg - bg) * t);
        const b = Math.round(bb + (lb - bb) * t);
        for (let py = 0; py < cell && y + py < height; py++) {
          let p = ((y + py) * width + x) * 4;
          for (let px = 0; px < cell && x + px < width; px++) {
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
