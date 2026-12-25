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
  // Caustic line sharpness — higher pinches the bright veins thinner/brighter.
  {
    type: 'slider',
    key: 'sharpness',
    label: 'Sharpness',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 4,
  },
  // fbm octaves driving the warped distance field.
  {
    type: 'slider',
    key: 'octaves',
    label: 'Octaves',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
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
  // B-type granularity — folds into the noise scale.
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
 * Caustic Water Mesh (static) — pool-floor light caustics.
 *
 * A domain-warped noise field is folded through |.|^sharpness to produce the
 * bright branching veins of underwater caustics, mapped through the fg ramp over
 * a dark bg. Sampled on a coarse cell grid (bounded by width*height).
 * Granularity multiplies the noise scale.
 */
// scheme-mode: cyclic — bright caustic veins from fg ramp over dark bg
export const causticWaterMesh: PatternGenerator = {
  name: 'caustic-water-mesh',
  schemeMode: 'cyclic',
  displayName: 'Caustic Water Mesh',
  description: 'Branching underwater light caustics dancing on a dark pool floor',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const sharpness = getParam(options, paramDefs, 'sharpness');
    const octaves = getParam(options, paramDefs, 'octaves');
    const cell = getParam(options, paramDefs, 'cell');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    const ramp = fgColors.map((c) => hexToRgb(c));
    const rampLen = ramp.length;

    const minDim = Math.min(width, height);
    const scale = (5.0 * granularity) / minDim;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    // Domain-warped fbm distance field using the shared core fbm helper
    // (default lacunarity 2 / gain 0.5 — same as the inline version it replaced).
    const fbm2 = (x: number, y: number): number => fbm(noise, x, y, octaves);

    for (let row = 0; row < rows; row++) {
      const py = row * cell;
      for (let col = 0; col < cols; col++) {
        const px = col * cell;
        const nx = px * scale + ox;
        const ny = py * scale + oy;
        // Domain warp: offset sample by a second noise lookup.
        const wx = nx + fbm2(nx + 11, ny + 7) * 1.5;
        const wy = ny + fbm2(nx - 5, ny - 3) * 1.5;
        const d = fbm2(wx, wy);
        // |.|^sharpness creates thin bright veins at the zero crossings.
        const vein = Math.pow(1 - Math.min(1, Math.abs(d)), sharpness);

        const ft = vein * (rampLen - 1);
        const i0 = Math.floor(ft);
        const i1 = Math.min(rampLen - 1, i0 + 1);
        const f = ft - i0;
        const a = ramp[i0];
        const b = ramp[i1];
        ctx.fillStyle = rgbToHex(
          (a[0] + (b[0] - a[0]) * f) * vein,
          (a[1] + (b[1] - a[1]) * f) * vein,
          (a[2] + (b[2] - a[2]) * f) * vein,
        );
        if (vein > 0.02) ctx.fillRect(px, py, cell + 1, cell + 1);
      }
    }
  },
};
