import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  createNoise2D,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'terraceCount',
    label: 'Terrace Count',
    min: 8,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'waviness',
    label: 'Growth Waviness',
    min: 0.15,
    max: 1.25,
    step: 0.05,
    defaultValue: 0.75,
  },
  {
    type: 'slider',
    key: 'edgeWidth',
    label: 'Pearly Edge Width',
    min: 0.04,
    max: 0.28,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'iridescence',
    label: 'Ordered Iridescence',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.9,
  },
  granularityParam({ label: 'Lamella Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function shadeRgb(color: Rgb, shade: number): Rgb {
  if (shade <= 1) {
    return [color[0] * shade, color[1] * shade, color[2] * shade];
  }
  const lift = clamp01(shade - 1);
  return [
    color[0] + (255 - color[0]) * lift,
    color[1] + (255 - color[1]) * lift,
    color[2] + (255 - color[2]) * lift,
  ];
}

/**
 * Nacre Growth Terraces — crisp, irregular shell-growth lamellae rather than
 * circular rings or a continuous film wash. A gently bowed growth coordinate
 * advances across the sheet. Its integer crossings are raised pearly lips;
 * three subordinate, ordered interference bands live inside every terrace.
 *
 * Granularity scales the centered growth coordinate. Consequently a 3x canvas
 * rendered at granularity 3 has the same local pitch at its centered crop as a
 * 1x canvas at granularity 1 (the canonical MUL oversample law).
 */
// scheme-mode: cyclic — each growth terrace advances through the shuffled foreground cycle
export const nacreGrowthTerraces: PatternGenerator = {
  name: 'nacre-growth-terraces',
  schemeMode: 'cyclic',
  displayName: 'Nacre Growth Terraces',
  description:
    'Irregular shell-growth lamellae with raised pearly lips and ordered interference bands nested inside each advancing terrace.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const terraceCount = getParam(options, paramDefs, 'terraceCount');
    const waviness = getParam(options, paramDefs, 'waviness');
    const edgeWidth = getParam(options, paramDefs, 'edgeWidth');
    const iridescence = getParam(options, paramDefs, 'iridescence');
    const granularity = getParam(options, paramDefs, 'granularity');

    const bgRgb = hexToRgb(bg) as Rgb;
    const accents = fgColors.map((color) => hexToRgb(color) as Rgb);
    if (accents.length === 0) accents.push(bgRgb);

    // Geometry is intentionally seeded only after the cyclic palette shuffle.
    const noise = createNoise2D(rand);
    const seedPhase = rand() * TWO_PI;
    const warpX = rand() * 31;
    const warpY = rand() * 31;
    const minDim = Math.max(1, Math.min(width, height));
    const cx = width * 0.5;
    const cy = height * 0.5;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Center-rooted short-edge coordinates. The broad quadratic bow gives
        // shell-like advancing fronts without collapsing into concentric rings.
        const px = ((x + 0.5 - cx) / minDim) * granularity;
        const py = ((y + 0.5 - cy) / minDim) * granularity;
        const coarse = noise(px * 1.7 + warpX, py * 1.25 + warpY);
        const fine = noise(px * 4.6 - warpY, py * 3.8 + warpX);
        const bow = py + 0.17 * px * px + 0.085 * Math.sin(px * 5.2 + seedPhase);
        const warpedGrowth = bow + waviness * (0.095 * coarse + 0.025 * fine);

        const terracePosition = warpedGrowth * terraceCount;
        const terrace = Math.floor(terracePosition);
        const local = terracePosition - terrace;

        // Three stable spectral orders per lamella. Their sequence is locked
        // to the terrace coordinate; waviness moves the whole stack together.
        const orderPosition = local * 3;
        const order = Math.floor(orderPosition);
        const orderLocal = orderPosition - order;
        const baseIndex = positiveModulo(terrace + order, accents.length);
        const nextIndex = positiveModulo(baseIndex + 1, accents.length);
        const orderedBlend = smoothstep(0.12, 0.88, orderLocal) * iridescence;
        let color = mixRgb(accents[baseIndex], accents[nextIndex], orderedBlend);

        // The terrace body retains a shell-substrate undertone; iridescence
        // changes the chromatic order strength rather than becoming a wash.
        const bodyStrength = 0.55 + iridescence * (0.18 + 0.1 * Math.cos(orderLocal * TWO_PI));
        color = mixRgb(bgRgb, color, bodyStrength);

        // A narrow lip exists only at the growth-front edge. A small shadow on
        // its far side makes it read as a stepped lamella, not a contour line.
        const edgeDistance = Math.min(local, 1 - local);
        const pearlyLip = 1 - smoothstep(0, edgeWidth, edgeDistance);
        const farShadow = 1 - smoothstep(edgeWidth, edgeWidth * 2.4, local);
        color = shadeRgb(color, 1 - farShadow * 0.18);
        color = mixRgb(color, shadeRgb(accents[nextIndex], 1.55), pearlyLip * 0.72);

        const index = (y * width + x) * 4;
        data[index] = Math.round(color[0]);
        data[index + 1] = Math.round(color[1]);
        data[index + 2] = Math.round(color[2]);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
