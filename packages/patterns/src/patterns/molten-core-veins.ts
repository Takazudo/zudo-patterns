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
  // Number of distinct cracked plates the molten crust breaks into.
  {
    type: 'slider',
    key: 'crackScale',
    label: 'Crack Scale',
    min: 1,
    max: 6,
    step: 0.5,
    defaultValue: 3,
  },
  // Glow width of the molten veins between the cooled plates.
  {
    type: 'slider',
    key: 'veinWidth',
    label: 'Vein Width',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Field sampling cell size in px (before granularity).
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  // B-type granularity — folds into the noise scale (finer crust at higher).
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
 * Molten Core Veins (static) — cooled crust cracked by glowing lava seams.
 *
 * An fbm field is thresholded into cooled (dark, plate-colored) regions; cells
 * whose field sits near a plate boundary glow as molten veins, brightness rising
 * toward the seam. Mapped through the fg ramp over a dark bg. Sampled on a coarse
 * cell grid (bounded by width*height). Granularity multiplies the noise scale.
 */
// scheme-mode: cyclic — molten vein glow from fg ramp over dark crust
export const moltenCoreVeins: PatternGenerator = {
  name: 'molten-core-veins',
  schemeMode: 'cyclic',
  displayName: 'Molten Core Veins',
  description: 'Cooled volcanic crust cracked by glowing molten lava seams',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const crackScale = getParam(options, paramDefs, 'crackScale');
    const veinWidth = getParam(options, paramDefs, 'veinWidth');
    const cell = getParam(options, paramDefs, 'cell');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    const ramp = fgColors.map((c) => hexToRgb(c));
    const rampLen = ramp.length;
    // Dark cooled crust color — darkened first fg.
    const crust: [number, number, number] = [
      ramp[0][0] * 0.18,
      ramp[0][1] * 0.18,
      ramp[0][2] * 0.18,
    ];

    const minDim = Math.min(width, height);
    const scale = (crackScale * granularity) / minDim;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let row = 0; row < rows; row++) {
      const py = row * cell;
      for (let col = 0; col < cols; col++) {
        const px = col * cell;
        const d = fbm(noise, px * scale + ox, py * scale + oy, 4);
        // Distance to the plate boundary (the d≈0 contour) → seam glow.
        const dist = Math.abs(d);
        let r: number, g: number, b: number;
        if (dist < veinWidth) {
          // Molten vein: brightest at the seam, fading to crust at the edge.
          const t = 1 - dist / veinWidth;
          const ft = t * (rampLen - 1);
          const i0 = Math.floor(ft);
          const i1 = Math.min(rampLen - 1, i0 + 1);
          const f = ft - i0;
          const a = ramp[i0];
          const c = ramp[i1];
          const glow = 0.35 + t * 0.65;
          r = (a[0] + (c[0] - a[0]) * f) * glow;
          g = (a[1] + (c[1] - a[1]) * f) * glow;
          b = (a[2] + (c[2] - a[2]) * f) * glow;
        } else {
          // Cooled crust plate.
          r = crust[0];
          g = crust[1];
          b = crust[2];
        }
        ctx.fillStyle = rgbToHex(r, g, b);
        ctx.fillRect(px, py, cell + 1, cell + 1);
      }
    }
  },
};
