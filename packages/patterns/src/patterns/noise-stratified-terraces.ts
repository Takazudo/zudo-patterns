import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'terraces', label: 'Terrace Levels', type: 'slider', min: 3, max: 9, step: 1, defaultValue: 6 },
  { key: 'erosion', label: 'Edge Erosion', type: 'slider', min: 0, max: 2.5, step: 0.1, defaultValue: 1.2 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 1, max: 7, step: 1, defaultValue: 5 },
  // Coarse-sampling cell size in px — bounds per-pixel cost on large canvases.
  { key: 'cellSize', label: 'Detail', type: 'slider', min: 1, max: 6, step: 1, defaultValue: 2, advanced: true },
  granularityParam(),
];

/**
 * Noise Stratified Terraces — fbm elevation quantized into solid stepped terraces,
 * each level a distinct palette tone, with a thin darker outline drawn on the
 * riser between adjacent steps. A domain-warp displacement erodes the terrace
 * rims into mesa-like scallops rather than clean isolines.
 */
// scheme-mode: indexed — terrace levels map to fg pool tones, risers darkened toward bg
export const noiseStratifiedTerraces: PatternGenerator = {
  name: 'noise-stratified-terraces',
  displayName: 'Noise Stratified Terraces',
  description: 'fBm elevation cut into stepped mesa terraces with eroded rims and thin riser outlines',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternColors(options);

    const terraces = getParam(options, paramDefs, 'terraces');
    const erosion = getParam(options, paramDefs, 'erosion');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cellSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const erodeNoise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;
    const eox = rand() * 1000;
    const eoy = rand() * 1000;

    const minDim = Math.min(width, height);
    const scale = (3.5 / minDim) * granularity;

    const rgbs = fgColors.map((c) => hexToRgb(c));

    const img = ctx.createImageData(width, height);
    const data = img.data;

    // Width of the riser outline as a fraction of one terrace step.
    const riserBand = 0.12;

    for (let y = 0; y < height; y += cell) {
      for (let x = 0; x < width; x += cell) {
        const sx = (x - width / 2) * scale + ox;
        const sy = (y - height / 2) * scale + oy;
        // Erosion warp: displace the elevation sample so terrace rims scallop.
        const ex = fbm(erodeNoise, sx + eox, sy + eoy, 2) * erosion;
        const ey = fbm(erodeNoise, sx + eox + 3.7, sy + eoy + 9.1, 2) * erosion;
        const elev = (fbm(noise, sx + ex, sy + ey, octaves) + 1) / 2;
        const stepF = elev * terraces;
        const level = Math.min(terraces - 1, Math.max(0, Math.floor(stepF)));
        const frac = stepF - Math.floor(stepF);
        const [tr, tg, tb] = rgbs[level % rgbs.length];
        // Near the top of each step (just below the next riser) darken toward
        // black to draw the contour outline between terraces.
        const onRiser = frac > 1 - riserBand ? 0.45 : 1;
        const r = tr * onRiser;
        const g = tg * onRiser;
        const b = tb * onRiser;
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
