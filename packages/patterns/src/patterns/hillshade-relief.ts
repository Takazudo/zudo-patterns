import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

// scheme-mode: minimal-2
export const hillshadeRelief: PatternGenerator = {
  name: 'hillshade-relief',
  displayName: 'Hillshade Relief',
  description:
    'A shaded-relief terrain map where slopes facing an imagined low sun glow bright and lee faces fall into shadow, sculpting noise hills into a 3D landform.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const octaves = Math.max(1, Math.round(getParam(options, paramDefs, 'octaves')));

    const noise = createNoise2D(rand);

    // Normalized light direction (low sun from upper-left)
    const lx = 0.5;
    const ly = -0.5;
    const lz = 1.0;
    const lLen = Math.sqrt(lx * lx + ly * ly + lz * lz);
    const nlx = lx / lLen;
    const nly = ly / lLen;
    const nlz = lz / lLen;

    // Sample spacing in world-space: granularity scales terrain frequency
    const freq = 2.5 * granularity;
    const shortEdge = Math.min(width, height);
    const eps = 1.5 / shortEdge;

    const fgRgb = hexToRgb(fgColors[0]);
    const bgRgb = hexToRgb(bg);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    const heightAt = (nx: number, ny: number): number =>
      fbm(noise, nx * freq, ny * freq, octaves);

    for (let y = 0; y < height; y++) {
      const ny = (y - height * 0.5) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width * 0.5) / shortEdge;

        // Central difference gradient
        const hL = heightAt(nx - eps, ny);
        const hR = heightAt(nx + eps, ny);
        const hD = heightAt(nx, ny - eps);
        const hU = heightAt(nx, ny + eps);

        // Surface normal from gradient
        let nX = hL - hR;
        let nY = hD - hU;
        let nZ = 2 * eps;
        const nLen = Math.sqrt(nX * nX + nY * nY + nZ * nZ) || 1;
        nX /= nLen;
        nY /= nLen;
        nZ /= nLen;

        // Lambert hillshade
        const shade = Math.max(0, nX * nlx + nY * nly + nZ * nlz);

        // Blend fg (lit) and bg (shadow)
        const r = Math.round(bgRgb[0] + shade * (fgRgb[0] - bgRgb[0]));
        const g = Math.round(bgRgb[1] + shade * (fgRgb[1] - bgRgb[1]));
        const b = Math.round(bgRgb[2] + shade * (fgRgb[2] - bgRgb[2]));

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
