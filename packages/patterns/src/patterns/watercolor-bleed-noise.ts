import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'pools', label: 'Pigment Pools', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  { key: 'bleed', label: 'Bleed Softness', type: 'slider', min: 0.5, max: 4, step: 0.1, defaultValue: 1.6 },
  { key: 'edgeDark', label: 'Edge Darkening', type: 'slider', min: 0, max: 0.6, step: 0.05, defaultValue: 0.25 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 6, step: 1, defaultValue: 4 },
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Watercolor Bleed — soft overlapping pigment pools whose boundaries are domain-
 * warped to mimic paper bleed, with darker accumulation at pool edges (the
 * watercolor "edge bloom" effect).
 */
// scheme-mode: indexed — bg paper + soft pigment pools from the fg pool
export const watercolorBleedNoise: PatternGenerator = {
  name: 'watercolor-bleed-noise',
  displayName: 'Watercolor Bleed',
  description: 'Domain-warped pigment pools with edge bloom, watercolor wash',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternColors(options);

    const pools = getParam(options, paramDefs, 'pools');
    const bleed = getParam(options, paramDefs, 'bleed');
    const edgeDark = getParam(options, paramDefs, 'edgeDark');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const minDim = Math.min(width, height);
    const scale = (2 / minDim) * granularity;

    const [pr, pg, pb] = hexToRgb(bg);
    const rgbs = fgColors.map((c) => hexToRgb(c));

    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const sx = (x - width / 2) * scale + ox;
        const sy = (y - height / 2) * scale + oy;
        // Warp the lookup coordinate so pool boundaries feather like wet paper.
        const wx = fbm(noise, sx + 2.1, sy, octaves) * bleed;
        const wy = fbm(noise, sx, sy + 4.7, octaves) * bleed;
        const v = (fbm(noise, sx + wx, sy + wy, octaves) + 1) / 2;
        const f = v * pools;
        const idx = Math.min(pools - 1, Math.max(0, Math.floor(f)));
        const frac = f - Math.floor(f);
        let [r, g, b] = rgbs[idx % rgbs.length];
        // Soft wash: blend pigment toward the paper, lighter in pool centers.
        const wash = 0.5 + 0.5 * frac;
        r = Math.round(pr + (r - pr) * wash);
        g = Math.round(pg + (g - pg) * wash);
        b = Math.round(pb + (b - pb) * wash);
        // Edge bloom: darken where we are near a pool boundary.
        const edge = Math.min(frac, 1 - frac) * 2;
        const dark = 1 - edgeDark * (1 - edge);
        r = Math.round(r * dark);
        g = Math.round(g * dark);
        b = Math.round(b * dark);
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
