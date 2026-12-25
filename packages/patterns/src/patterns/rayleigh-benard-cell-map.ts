import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const TWO_PI = Math.PI * 2;
const ROOT_THREE_OVER_TWO = Math.sqrt(3) * 0.5;
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Scale',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'select',
    key: 'rollBias',
    label: 'Roll Bias',
    options: [
      { value: 0, label: 'Rolls' },
      { value: 1, label: 'Hex' },
    ],
    defaultValue: 1,
  },
  {
    type: 'slider',
    key: 'boundaryWidth',
    label: 'Sinking Boundary Width',
    min: 0.04,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.16,
  },
  {
    type: 'slider',
    key: 'relief',
    label: 'Thermal Relief',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.75,
  },
  granularityParam({ label: 'Cell Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Rayleigh–Bénard Cell Map — a plan-view convection field, not a polygon
 * tessellation. Three 120-degree roll modes interfere to form the canonical
 * hexagonal planform: hot upwellings occupy the cell interiors while the
 * cool, sinking separatrices form a connected dark network. The relief term
 * shades the analytic field gradient so the result reads as circulation over
 * a temperature surface rather than as a generic hex grid or Voronoi map.
 */
// scheme-mode: indexed — temperature and relief address palette[0..7] directly
export const rayleighBenardCellMap: PatternGenerator = {
  name: 'rayleigh-benard-cell-map',
  displayName: 'Rayleigh–Bénard Cell Map',
  description:
    'Ordered convection cells seen from above, with luminous thermal upwellings enclosed by a connected network of dark sinking boundaries.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const cellScale = getParam(options, paramDefs, 'cellScale');
    const rollBias = Math.round(getParam(options, paramDefs, 'rollBias'));
    const boundaryWidth = getParam(options, paramDefs, 'boundaryWidth');
    const relief = getParam(options, paramDefs, 'relief');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Two seed-derived translations preserve the ordered planform while making
    // each slug a different window onto that field. They are drawn only after
    // the canonical param-randomization prefix.
    const offsetX = rand() - 0.5;
    const offsetY = rand() - 0.5;
    const density = Math.max(0.2, cellScale * granularity);
    const minDim = Math.max(1, Math.min(width, height));
    const cx = width * 0.5;
    const cy = height * 0.5;

    const colors: Array<[number, number, number]> = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)) as [number, number, number]);
    }

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = ((y - cy) / minDim) * density + offsetY;
      for (let x = 0; x < width; x++) {
        const px = ((x - cx) / minDim) * density + offsetX;

        let heat: number;
        let gradientX: number;
        let gradientY: number;

        if (rollBias === 0) {
          // The alternate physical regime is a single ordered roll family.
          const a = TWO_PI * px;
          heat = (Math.cos(a) + 1) * 0.5;
          gradientX = -Math.sin(a);
          gradientY = 0;
        } else {
          // Hexagonal Bénard planform: three equal wave vectors separated by
          // 120 degrees. Their sum is bounded by [-1.5, 3].
          const a = TWO_PI * px;
          const b = TWO_PI * (-0.5 * px + ROOT_THREE_OVER_TWO * py);
          const c = TWO_PI * (-0.5 * px - ROOT_THREE_OVER_TWO * py);
          const wave = Math.cos(a) + Math.cos(b) + Math.cos(c);
          heat = clamp01((wave + 1.5) / 4.5);

          // Analytic gradient of the three-wave field. Its direction provides
          // a stable upper-left relief light without perturbing cell topology.
          gradientX = -Math.sin(a) + 0.5 * Math.sin(b) + 0.5 * Math.sin(c);
          gradientY = ROOT_THREE_OVER_TWO * (Math.sin(c) - Math.sin(b));
        }

        // boundaryWidth expands the cold sinking separatrix. Unlike an edge
        // stroke, this is a temperature threshold in the continuous field.
        const convection = smoothstep(
          boundaryWidth,
          Math.min(1, boundaryWidth + 0.46),
          heat,
        );
        const slopeLength = Math.sqrt(gradientX * gradientX + gradientY * gradientY + 0.04);
        const light = clamp01(
          0.5 + 0.5 * (-0.78 * gradientX - 0.62 * gradientY) / slopeLength,
        );
        const relieved = clamp01(
          convection * ((1 - relief) + relief * (0.58 + 0.42 * light))
            + heat * relief * 0.14,
        );
        const bucket = Math.min(PALETTE_SIZE - 1, Math.floor(relieved * PALETTE_SIZE));
        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
