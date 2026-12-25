import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'warp', label: 'Vein Warp', type: 'slider', min: 0, max: 3, step: 0.1, defaultValue: 1.6 },
  { key: 'sharpness', label: 'Vein Sharpness', type: 'slider', min: 1, max: 12, step: 0.5, defaultValue: 6 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 7, step: 1, defaultValue: 4 },
  // Coarse-sampling cell size in px — bounds per-pixel cost on large canvases.
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Marble Fracture Vein — domain-warped fbm folded through a ridge function
 * (1 - |n|)^sharpness so the iso-zero crossings collapse into thin, bright
 * crystalline veins that fracture a darker stone field. Higher warp pushes the
 * veins into angular, cracked shards rather than smooth flowing strands.
 */
// scheme-mode: semantic — stone field from fg pool, veins blended toward the brightest fg
export const marbleFractureVein: PatternGenerator = {
  name: 'marble-fracture-vein',
  displayName: 'Marble Fracture Vein',
  description: 'Domain-warped fbm folded into thin crystalline crack-veins fracturing a deep stone field',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const warp = getParam(options, paramDefs, 'warp');
    const sharpness = getParam(options, paramDefs, 'sharpness');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const warpNoise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const wox = rand() * 1000;
    const woy = rand() * 1000;

    const minDim = Math.min(width, height);
    const scale = (3.2 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));
    // Stone body cycles the darker portion of the pool; the vein color is the
    // single brightest fg so the cracks read as luminous mineral seams.
    const veinRgb = rgbs.reduce((a, b) => (b[0] + b[1] + b[2] > a[0] + a[1] + a[2] ? b : a), rgbs[0]);

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const sx = (x - width / 2) * scale + ox;
        const sy = (y - height / 2) * scale + oy;
        // Domain warp: offset the sample point by a second noise field.
        const dx = fbm(warpNoise, sx + wox, sy + woy, 3) * warp;
        const dy = fbm(warpNoise, sx + wox + 5.2, sy + woy + 1.3, 3) * warp;
        const n = fbm(noise, sx + dx, sy + dy, octaves);
        // Ridge fold: zero-crossings of n become thin bright ridges.
        const ridge = Math.pow(1 - Math.min(1, Math.abs(n)), sharpness);
        const body = (n + 1) / 2;
        const bodyIdx = Math.min(rgbs.length - 1, Math.max(0, Math.floor(body * rgbs.length)));
        const [br, bg2, bb] = rgbs[bodyIdx % rgbs.length];
        const r = br + (veinRgb[0] - br) * ridge;
        const g = bg2 + (veinRgb[1] - bg2) * ridge;
        const b = bb + (veinRgb[2] - bb) * ridge;
        for (let yy = 0; yy < cell && y + yy < height; yy++) {
          let p = ((y + yy) * width + x) * 4;
          for (let xx = 0; xx < cell && x + xx < width; xx++) {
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
