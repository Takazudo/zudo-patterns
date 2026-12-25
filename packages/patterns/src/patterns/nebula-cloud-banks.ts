import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  createNoise2D,
  fbm,
  hexToRgb,
  rgbToHex,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // fbm octave count — cloud richness / detail.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  // Brightness contrast of the cloud — higher pushes wisps brighter against dark.
  {
    type: 'slider',
    key: 'contrast',
    label: 'Contrast',
    min: 0.5,
    max: 3,
    step: 0.05,
    defaultValue: 1.4,
  },
  // Sampling cell size in px (before granularity).
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 3,
  },
  // B-type granularity — folds into the noise sampling scale.
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Nebula Cloud Banks (static) — multi-octave fbm gas clouds with bright filaments.
 *
 * Two fbm layers are sampled on a coarse cell grid: a soft base cloud and a
 * higher-frequency filament layer. The combined density indexes a ramp built
 * from the shuffled fg palette over the dark bg, producing deep-space cloud
 * banks. Granularity multiplies the noise scale (higher = finer cloud).
 */
// scheme-mode: cyclic — rich fg ramp cloud over dark bg
export const nebulaCloudBanks: PatternGenerator = {
  name: 'nebula-cloud-banks',
  schemeMode: 'cyclic',
  displayName: 'Nebula Cloud Banks',
  description: 'Soft cosmic gas clouds laced with bright wispy filaments',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const octaves = getParam(options, paramDefs, 'octaves');
    const contrast = getParam(options, paramDefs, 'contrast');
    const cell = getParam(options, paramDefs, 'cell');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    // Random sample offset so seeds explore different regions of the field.
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    const ramp = fgColors.map((c) => hexToRgb(c));
    const rampLen = ramp.length;

    const minDim = Math.min(width, height);
    const scale = (3.0 * granularity) / minDim;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let row = 0; row < rows; row++) {
      const py = row * cell;
      for (let col = 0; col < cols; col++) {
        const px = col * cell;
        const nx = px * scale + ox;
        const ny = py * scale + oy;
        const base = (fbm(noise, nx, ny, octaves) + 1) / 2;
        const fil = Math.abs(fbm(noise, nx * 2.3 + 50, ny * 2.3 + 50, octaves));
        let density = base + fil * 0.6;
        density = Math.min(1, Math.max(0, (density - 0.25) * contrast));

        const ft = density * (rampLen - 1);
        const i0 = Math.floor(ft);
        const i1 = Math.min(rampLen - 1, i0 + 1);
        const f = ft - i0;
        const a = ramp[i0];
        const b = ramp[i1];
        // Fade toward bg where density is low (clouds thin to dark space).
        const fade = density;
        ctx.fillStyle = rgbToHex(
          (a[0] + (b[0] - a[0]) * f) * fade,
          (a[1] + (b[1] - a[1]) * f) * fade,
          (a[2] + (b[2] - a[2]) * f) * fade,
        );
        if (fade > 0.04) ctx.fillRect(px, py, cell + 1, cell + 1);
      }
    }
  },
};
