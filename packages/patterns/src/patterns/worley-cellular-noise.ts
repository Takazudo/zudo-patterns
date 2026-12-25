import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'cellScale', label: 'Cell Scale', type: 'slider', min: 2, max: 14, step: 0.5, defaultValue: 6 },
  { key: 'contrast', label: 'Edge Contrast', type: 'slider', min: 0.3, max: 3, step: 0.1, defaultValue: 1.4 },
  granularityParam(),
  { key: 'colorBands', label: 'Color Bands', type: 'slider', min: 2, max: 7, step: 1, defaultValue: 4, advanced: true },
];

/**
 * Worley / cellular noise — the classic F1 distance field over a jittered
 * lattice of feature points. Each pixel takes the distance to its nearest
 * feature point (hashed per lattice cell), shaded into palette bands. The
 * lattice scale is centered via centeredCoord (granularity root point).
 * Per-pixel work is bounded to a 3×3 neighbourhood lookup.
 */
// scheme-mode: semantic — bg + Worley distance-band colors from fg pool
export const worleyCellularNoise: PatternGenerator = {
  name: 'worley-cellular-noise',
  displayName: 'Worley Cellular Noise',
  description: 'Worley F1 cellular noise — jittered feature-point distance field in palette bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseScale = getParam(options, paramDefs, 'cellScale');
    const contrast = getParam(options, paramDefs, 'contrast');
    const colorBands = Math.max(2, Math.round(getParam(options, paramDefs, 'colorBands')));

    // Per-seed hash salt — consume rand() unconditionally.
    const salt = Math.floor(rand() * 65536);

    // Pre-parse band colors (bg → fg ramp) outside the pixel loop.
    const bandRgb: [number, number, number][] = [];
    for (let b = 0; b < colorBands; b++) {
      const t = colorBands === 1 ? 0 : b / (colorBands - 1);
      bandRgb.push(hexToRgb(lerpColor(bg, fgColors[b % fgColors.length], 0.25 + 0.7 * t)));
    }

    const minDim = Math.min(width, height);

    // Deterministic 2D hash → feature-point offset in [0,1).
    const hashPoint = (ix: number, iy: number): { fx: number; fy: number } => {
      let h = (ix * 374761393 + iy * 668265263 + salt * 1274126177) | 0;
      h = (h ^ (h >>> 13)) * 1274126177;
      h = (h ^ (h >>> 16)) >>> 0;
      const fx = (h & 0xffff) / 65536;
      const fy = ((h >>> 16) & 0xffff) / 65536;
      return { fx, fy };
    };

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, baseScale, granularity);
        const cx = Math.floor(wx);
        const cy = Math.floor(wy);
        let f1 = Infinity;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const gx = cx + ox;
            const gy = cy + oy;
            const { fx, fy } = hashPoint(gx, gy);
            const px = gx + fx;
            const py = gy + fy;
            const dx = px - wx;
            const dy = py - wy;
            const d = dx * dx + dy * dy;
            if (d < f1) f1 = d;
          }
        }
        let v = Math.sqrt(f1) * contrast;
        if (v > 1) v = 1;
        const band = Math.min(colorBands - 1, Math.floor(v * colorBands));
        const c = bandRgb[band];
        const p = (y * width + x) * 4;
        data[p] = c[0];
        data[p + 1] = c[1];
        data[p + 2] = c[2];
        data[p + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
