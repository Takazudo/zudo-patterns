import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandScale',
    label: 'Oxide Band Scale',
    min: 4,
    max: 12,
    step: 0.25,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'warpStrength',
    label: 'Terrace Warp',
    min: 0.35,
    max: 1.8,
    step: 0.05,
    defaultValue: 1.1,
  },
  {
    type: 'slider',
    key: 'brushDensity',
    label: 'Brush Density',
    min: 0.25,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'oxideOffset',
    label: 'Oxide Order Offset',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.65,
  },
  granularityParam({ label: 'Terrace Granularity' }),
];

function fract(value: number): number {
  return value - Math.floor(value);
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Integer-coordinate grain hash: deterministic brush texture without PRNG draws per pixel. */
function hash2(x: number, y: number): number {
  let value = Math.imul(x | 0, 0x1f123bb5) ^ Math.imul(y | 0, 0x5f356495);
  value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
  value ^= value >>> 12;
  return (value >>> 0) / 4294967296;
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Anodized Interference Bands — oxide-thickness steps over a brushed alloy.
 *
 * A dominant oblique thickness ramp is quantized into terraces before it is
 * mapped through the shuffled foreground cycle. Two transverse sine bends
 * distort those terrace boundaries without replacing their ordered topology,
 * so the result remains a repeating oxide sequence rather than a marble field.
 * The interference colour is deliberately mixed back into a metallic ground;
 * long horizontal grain and bright terrace lips keep the substrate legible.
 */
// scheme-mode: cyclic — ordered oxide terraces repeat through the shuffled fg cycle over metal
export const anodizedInterferenceBands: PatternGenerator = {
  name: 'anodized-interference-bands',
  schemeMode: 'cyclic',
  displayName: 'Anodized Interference Bands',
  description:
    'Warped oxide-thickness terraces repeat restrained palette orders across a finely brushed alloy surface',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const bandScale = getParam(options, paramDefs, 'bandScale');
    const warpStrength = getParam(options, paramDefs, 'warpStrength');
    const brushDensity = getParam(options, paramDefs, 'brushDensity');
    const oxideOffset = getParam(options, paramDefs, 'oxideOffset');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;

    const bgRgb = hexToRgb(bg);
    const accents = fgColors.map((color) => hexToRgb(color));
    const accentCount = Math.max(1, accents.length);
    const shortEdge = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const frequency = bandScale * granularity;
    const terraceRate = 2.5;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const logicalPixelY = y + 0.5 - offsetY;
      const ny = (logicalPixelY - logicalHeight * 0.5) / shortEdge;
      // Brush density controls the actual spacing of narrow y-locked hairs.
      // Their row identity persists over long x runs, unlike isotropic grain.
      const brushCoordinate = logicalPixelY * (0.03 + brushDensity * brushDensity * 0.18);
      const brushRow = Math.floor(brushCoordinate);
      const hairDistance = Math.abs(fract(brushCoordinate) - 0.5);
      const hairLine = 1 - smoothstep(0.07, 0.22, hairDistance);
      for (let x = 0; x < width; x++) {
        const logicalPixelX = x + 0.5 - offsetX;
        const logicalX = x - offsetX;
        const nx = (logicalPixelX - logicalWidth * 0.5) / shortEdge;
        const along = nx * 0.91 + ny * 0.42;
        const across = -nx * 0.42 + ny * 0.91;
        const bendA = Math.sin((across * frequency * 0.78 + nx * 0.7) * Math.PI * 2);
        const bendB = Math.sin((across * frequency * 1.61 - ny * 1.3) * Math.PI * 2 + 1.7);
        const thickness = along * frequency
          + warpStrength * (bendA * 0.18 + bendB * 0.065)
          + oxideOffset * 3;
        const terraceCoordinate = thickness * terraceRate;
        const terraceIndex = Math.floor(terraceCoordinate);
        const orderIndex = ((terraceIndex % accentCount) + accentCount) % accentCount;
        const accent = accents[orderIndex] ?? bgRgb;

        // A terrace is mostly one restrained order. A small neighbor admixture
        // close to its far lip suggests a thin-film transition without turning
        // the whole surface into a continuous rainbow gradient.
        const nextAccent = accents[(orderIndex + 1) % accentCount] ?? accent;
        const withinTerrace = fract(terraceCoordinate);
        const orderBlend = 0.16 * smoothstep(0.68, 0.96, withinTerrace);
        const oxideR = accent[0] + (nextAccent[0] - accent[0]) * orderBlend;
        const oxideG = accent[1] + (nextAccent[1] - accent[1]) * orderBlend;
        const oxideB = accent[2] + (nextAccent[2] - accent[2]) * orderBlend;

        const brushSegment = Math.floor(
          logicalX / Math.max(3, shortEdge * (0.11 - brushDensity * 0.025)),
        );
        const coarseHair = hash2(brushRow, brushSegment) - 0.5;
        const fineHair = hash2(
          Math.floor(logicalPixelY * (0.34 + brushDensity * 0.31)) * 11 + 7,
          Math.floor(logicalX / Math.max(2, shortEdge * 0.025)),
        ) - 0.5;
        const hairGlint = Math.pow(hash2(brushRow * 23 + 3, brushSegment * 5 + 17), 14);
        const brush = coarseHair * (12 + brushDensity * 15)
          + fineHair * 6
          + hairGlint * 15
          + (hairLine - 0.24) * (12 + brushDensity * 10);

        const lipDistance = Math.min(withinTerrace, 1 - withinTerrace);
        const terraceLip = 18 * (1 - smoothstep(0.015, 0.1, lipDistance));
        const vignette = Math.max(0.78, 1 - 0.1 * Math.hypot(nx, ny));
        const metalMix = 0.43;
        const r = (bgRgb[0] * (1 - metalMix) + oxideR * metalMix + brush + terraceLip) * vignette;
        const g = (bgRgb[1] * (1 - metalMix) + oxideG * metalMix + brush + terraceLip) * vignette;
        const b = (bgRgb[2] * (1 - metalMix) + oxideB * metalMix + brush + terraceLip + 3) * vignette;

        const index = (y * width + x) * 4;
        data[index] = clampByte(r);
        data[index + 1] = clampByte(g);
        data[index + 2] = clampByte(b);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
