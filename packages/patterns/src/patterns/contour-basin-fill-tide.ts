import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hashString,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

type Rgb = [number, number, number];

const PATTERN_NAME = 'contour-basin-fill-tide';
const PI = Math.PI;
const TWO_PI = PI * 2;
const CARRIER_LIMIT = TWO_PI;
const CARRIER_WARP = 1.55;
const PALETTE_SIZE = 8;
const UINT32_RANGE = 0x1_0000_0000;
const BASIN_SALT_RANGE = 29.7;
const BASIN_SALT_OFFSET = 0.19;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'basinScale',
    label: 'Basin Scale',
    min: 2,
    max: 12,
    step: 0.5,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'contourLevels',
    label: 'Contour Levels',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'tideRange',
    label: 'Tide Range',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'tidePhase',
    label: 'Tide Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Basin Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  tidePhase: {
    paramKey: 'tidePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/** Maps the signed carrier to a seam-safe tide without offset-center mirrors. */
export function resolveContourTideAmount(tidePhase: number): number {
  const carrierAngle = TWO_PI * positiveFraction(tidePhase / (2 * CARRIER_LIMIT));
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return Math.sin(warpedAngle);
}

/**
 * Derives the fixed basin origin from the host-visible layout scale shared by
 * both render lanes. Contour styling, tide controls, and oversample density do
 * not re-seed the terrain underneath them.
 */
export function resolveContourBasinSalt(options: PatternOptions): number {
  const structuralKey = f(getParam(options, paramDefs, 'basinScale'));
  const unitSalt = f(
    hashString(`${PATTERN_NAME}:basins:${structuralKey}`) / UINT32_RANGE,
  );
  return f(f(unitSalt * f(BASIN_SALT_RANGE)) + f(BASIN_SALT_OFFSET));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hash01(x: number, y: number, salt: number): number {
  // Same float32 input pair and iqint1/hash21 avalanche as the fragment
  // shader. Unlike a sine hash, this stays bit-stable across JS and GLSL.
  return hash21(f(f(x) + salt), f(f(y) - salt));
}

interface BasinSample {
  readonly elevation: number;
  readonly basinClass: number;
}

function sampleBasin(qx: number, qy: number, seedSalt: number): BasinSample {
  const baseX = Math.floor(qx);
  const baseY = Math.floor(qy);
  let nearestDistanceSquared = Number.POSITIVE_INFINITY;
  let secondDistanceSquared = Number.POSITIVE_INFINITY;
  let nearestCellX = 0;
  let nearestCellY = 0;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cellX = baseX + ox;
      const cellY = baseY + oy;
      const siteX = cellX + 0.16 + hash01(cellX, cellY, seedSalt) * 0.68;
      const siteY = cellY + 0.16 + hash01(cellX + 19.7, cellY - 8.3, seedSalt) * 0.68;
      const dx = qx - siteX;
      const dy = qy - siteY;
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < nearestDistanceSquared) {
        secondDistanceSquared = nearestDistanceSquared;
        nearestDistanceSquared = distanceSquared;
        nearestCellX = cellX;
        nearestCellY = cellY;
      } else if (distanceSquared < secondDistanceSquared) {
        secondDistanceSquared = distanceSquared;
      }
    }
  }

  const nearest = Math.sqrt(nearestDistanceSquared);
  const second = Math.sqrt(secondDistanceSquared);
  const basinClass = hash01(nearestCellX + 31.4, nearestCellY - 21.8, seedSalt);
  const divide = 1 - smoothstep(0.015, 0.18, second - nearest);
  const shelfUndulation = 0.045 * Math.sin(qx * 2.13 + basinClass * PI * 2)
    + 0.035 * Math.sin(qy * 2.71 - qx * 0.37 + seedSalt);
  const elevation = clamp01(nearest / (0.62 + basinClass * 0.12) + divide * 0.17 + shelfUndulation);
  return { elevation, basinClass };
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function shadeRgb(color: Rgb, amount: number): Rgb {
  return [color[0] * amount, color[1] * amount, color[2] * amount];
}

/**
 * Contour Basin Fill Tide — seeded cellular minima define independent terrain
 * basins and the nearest-site ridges define their divides. A single reversible
 * water level admits elevation bands in order, darkens the live shoreline at
 * the crest, and removes those exact bands on the falling half of the sine.
 * No screen-y threshold or translated contour texture participates.
 */
// scheme-mode: cyclic — submerged elevation bands walk the seeded foreground cycle
export const contourBasinFillTide: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Contour Basin Fill Tide',
  description:
    'Seeded terrain basins fill contour by contour to a dark shoreline crest, then drain through the identical elevation bands as the tide reverses.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Measured by pgen#4987 at 960x540 with 30 warmup + 120 sampled frames;
  // conservative max across the default and frozen non-default states.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./contour-basin-fill-tide.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_basinScale: getParam(options, paramDefs, 'basinScale') * granularity,
        u_contourLevels: getParam(options, paramDefs, 'contourLevels'),
        u_tideRange: getParam(options, paramDefs, 'tideRange'),
        u_tidePhase: getParam(options, paramDefs, 'tidePhase'),
        u_seedSalt: resolveContourBasinSalt(options),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const colors = [hexToRgb(bg) as Rgb, ...fg];
    const basinScale = getParam(options, paramDefs, 'basinScale');
    const contourLevels = Math.max(2, Math.round(getParam(options, paramDefs, 'contourLevels')));
    const tideRange = getParam(options, paramDefs, 'tideRange');
    const tidePhase = getParam(options, paramDefs, 'tidePhase');
    const granularity = getParam(options, paramDefs, 'granularity');
    const effectiveBasinScale = basinScale * granularity;
    const seedSalt = resolveContourBasinSalt(options);
    const minDim = Math.max(1, Math.min(width, height));
    const tideAmount = resolveContourTideAmount(tidePhase);
    // tideRange controls both the span and the resting shelf reached at the
    // neutral carrier, so the amplitude control remains visibly causal in a
    // still preview while phase 0 stays near the middle of the basin relief.
    const waterLevel = 0.42 + tideRange * (0.075 + 0.42 * tideAmount);
    const crestWidth = Math.max(0.008, 0.46 / contourLevels);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    for (let y = 0; y < height; y++) {
      const py = ((y + 0.5 - height * 0.5) / minDim) * effectiveBasinScale;
      for (let x = 0; x < width; x++) {
        const px = ((x + 0.5 - width * 0.5) / minDim) * effectiveBasinScale;
        const { elevation, basinClass } = sampleBasin(px, py, seedSalt);
        const scaledElevation = elevation * contourLevels;
        const band = Math.min(contourLevels - 1, Math.floor(scaledElevation));
        const withinBand = scaledElevation - band;
        const bucket = 1 + ((band + Math.floor(basinClass * 3)) % 7);
        const bandColor = colors[Math.min(PALETTE_SIZE - 1, bucket)];

        // Dry land is a muted relief map. Flooded land adopts its elevation
        // band color; the live shoreline is the darkest material in the basin.
        let color = mixRgb(colors[0], bandColor, withinBand < 0.075 ? 0.42 : 0.16);
        if (elevation <= waterLevel) {
          color = mixRgb(colors[0], bandColor, withinBand < 0.075 ? 0.94 : 0.76);
          if (waterLevel - elevation <= crestWidth) {
            color = shadeRgb(color, 0.5);
          }
        }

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
