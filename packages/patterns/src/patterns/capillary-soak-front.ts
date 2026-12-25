import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hashString,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'capillary-soak-front';
const PI = Math.PI;
const TWO_PI = PI * 2;
const CARRIER_LIMIT = TWO_PI;
const CARRIER_WARP = 1.55;
const UINT32_RANGE = 0x1_0000_0000;
const FIBER_SALT_RANGE = 23.7;
const FIBER_SALT_OFFSET = 0.31;
const f = Math.fround;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fiberScale',
    label: 'Fiber Scale',
    min: 3,
    max: 14,
    step: 0.5,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'wickBranching',
    label: 'Wick Branching',
    min: 0,
    max: 1.25,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Wet Rim Width',
    min: 0.03,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  {
    type: 'slider',
    key: 'soakPhase',
    label: 'Soak Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Fiber Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  soakPhase: {
    paramKey: 'soakPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [PI],
  },
};

function positiveFraction(value: number): number {
  return value - Math.floor(value);
}

/** Maps the signed carrier to a seam-safe drive without offset-center mirrors. */
export function resolveCapillarySoakAmount(soakPhase: number): number {
  const carrierAngle = TWO_PI * positiveFraction(soakPhase / (2 * CARRIER_LIMIT));
  const sine = Math.sin(carrierAngle);
  const cosine = Math.cos(carrierAngle);
  const warpedAngle = carrierAngle + CARRIER_WARP * sine * cosine * cosine;
  return Math.sin(warpedAngle);
}

/**
 * Derives the porous-fiber origin from host-visible layout controls shared by
 * both render lanes. Rim, phase, and granularity stay excluded so appearance,
 * motion, and oversample compensation never re-seed the physical sheet.
 */
export function resolveCapillaryFiberSalt(options: PatternOptions): number {
  const structuralKey = [
    f(getParam(options, paramDefs, 'fiberScale')),
    f(getParam(options, paramDefs, 'wickBranching')),
  ].join(':');
  const unitSalt = f(hashString(`${PATTERN_NAME}:fibers:${structuralKey}`) / UINT32_RANGE);
  return f(f(unitSalt * f(FIBER_SALT_RANGE)) + f(FIBER_SALT_OFFSET));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function hash01(x: number, y: number, salt: number): number {
  const value = Math.sin(x * 109.417 + y * 283.133 + salt * 91.17) * 36107.294681;
  return value - Math.floor(value);
}

/** Pixel-center twin of the GLSL feather's `csfHash01(fragCoord, ...)`. */
export function resolveCapillaryFeatherStipple(
  pixelX: number,
  pixelY: number,
  seedSalt: number,
): number {
  return hash01(pixelX + 0.5, pixelY + 0.5, seedSalt + 11.9);
}

function pointSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lengthSquared = abx * abx + aby * aby;
  const t = clamp01(((px - ax) * abx + (py - ay) * aby) / Math.max(1e-9, lengthSquared));
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  return Math.sqrt(dx * dx + dy * dy);
}

function fiberColumnX(column: number, qy: number, seedSalt: number): number {
  const offset = hash01(column, 0, seedSalt);
  const bend = hash01(column, 1, seedSalt);
  const phase = hash01(column, 2, seedSalt) * TWO_PI;
  return column
    + 0.5
    + (offset - 0.5) * 0.36
    + Math.sin(qy * (0.58 + bend * 0.32) + phase) * (0.07 + offset * 0.08);
}

/**
 * Distance to a connected porous-fiber graph. Longitudinal carrier fibers
 * cross the whole sheet; diagonal junctions join neighboring carriers. This
 * graph drives front arrival instead of being painted over an unrelated mask.
 */
function fiberNetworkDistance(
  qx: number,
  qy: number,
  branching: number,
  seedSalt: number,
): number {
  const baseX = Math.floor(qx);
  const baseY = Math.floor(qy);
  let closest = Number.POSITIVE_INFINITY;
  const branchAmount = clamp01(branching / 1.25);

  for (let ox = -1; ox <= 1; ox++) {
    const column = baseX + ox;
    closest = Math.min(closest, Math.abs(qx - fiberColumnX(column, qy, seedSalt)));

    for (let oy = -1; oy <= 1; oy++) {
      const row = baseY + oy;
      const sideHash = hash01(column, row, seedSalt + 3.1);
      const heightHash = hash01(column + 7.3, row - 4.7, seedSalt + 5.9);
      const side = sideHash < 0.5 ? -1 : 1;
      const startY = row + 0.2 + heightHash * 0.16;
      const endY = row + 0.78 - sideHash * 0.14;
      const startX = fiberColumnX(column, startY, seedSalt);
      const neighborX = fiberColumnX(column + side, endY, seedSalt);
      const reach = 0.18 + branchAmount * 0.82;
      const endX = startX + (neighborX - startX) * reach;
      const branchDistance = pointSegmentDistance(
        qx,
        qy,
        startX,
        startY,
        endX,
        endY,
      ) + (1 - branchAmount) * 0.16;
      closest = Math.min(closest, branchDistance);
    }
  }

  return closest;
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
 * Capillary Soak Front — a lower ink reservoir advances through a deterministic
 * paper-fiber graph. Longitudinal carriers and diagonal junctions lower local
 * arrival time, pulling connected fingers ahead of the mean front; the signed
 * arrival field supplies a stippled feather followed by a darker wet rim.
 * soakPhase changes only the fill threshold, making advance and retreat exact
 * reversals instead of an opacity wipe or an independently morphing blob.
 */
// scheme-mode: indexed — paper, ink, and accent material slots are not shuffled
export const capillarySoakFront: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Capillary Soak Front',
  description:
    'Ink advances and retreats through deterministic branching paper fibers, leaving a stippled feather and a distinctly darker wet rim at the capillary front.',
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
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./capillary-soak-front.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const oversampleScale = getOversampleScale(options);
      const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
      return {
        u_fiberScale: getParam(options, paramDefs, 'fiberScale') * granularity,
        u_granularity: granularity,
        u_wickBranching: getParam(options, paramDefs, 'wickBranching'),
        u_rimWidth: getParam(options, paramDefs, 'rimWidth'),
        u_soakPhase: getParam(options, paramDefs, 'soakPhase'),
        u_seedSalt: resolveCapillaryFiberSalt(options),
        u_oversampleScale: oversampleScale,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const fiberScale = getParam(options, paramDefs, 'fiberScale');
    const wickBranching = getParam(options, paramDefs, 'wickBranching');
    const rimWidth = getParam(options, paramDefs, 'rimWidth');
    const soakPhase = getParam(options, paramDefs, 'soakPhase');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const effectiveFiberScale = fiberScale * granularity;
    const seedSalt = resolveCapillaryFiberSalt(options);

    const paper = hexToRgb(paletteAt(colorScheme, 0)) as Rgb;
    const ink = hexToRgb(paletteAt(colorScheme, 1)) as Rgb;
    const accent = hexToRgb(paletteAt(colorScheme, 2)) as Rgb;
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const phaseAmount = resolveCapillarySoakAmount(soakPhase);
    const wetLevel = 0.48 + phaseAmount * 0.22;
    const wetRimSpan = 0.018 + rimWidth * 0.22;
    const featherSpan = 0.03 + 0.028 * clamp01(wickBranching / 1.25);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const logicalY = y - offsetY;
      const py = (logicalY + 0.5 - logicalHeight * 0.5) / minDim;
      for (let x = 0; x < width; x++) {
        const logicalX = x - offsetX;
        const px = (logicalX + 0.5 - logicalWidth * 0.5) / minDim;
        const qx = px * effectiveFiberScale;
        const qy = py * effectiveFiberScale;
        const fiberDistance = fiberNetworkDistance(qx, qy, wickBranching, seedSalt);
        const channel = Math.exp(-fiberDistance * fiberDistance * 110);
        const poreInfluence = Math.exp(-fiberDistance * fiberDistance * 18);

        // A reservoir below the sheet advances upward. The connected network
        // lowers local arrival time, pulling narrow fingers ahead of a broad,
        // corrugated absorption front. This is deliberately not a radial mask.
        const verticalArrival = 0.5 - py * granularity;
        const frontCorrugation = 0.028 * Math.sin(qx * 0.72 + seedSalt * 1.7)
          + 0.016 * Math.sin(qx * 1.83 - seedSalt * 0.91);
        const branchAmount = clamp01(wickBranching / 1.25);
        const capillaryAdvance = (0.045 + branchAmount * 0.085) * Math.pow(channel, 0.58)
          + branchAmount * 0.025 * poreInfluence;
        const arrival = verticalArrival + frontCorrugation - capillaryAdvance;
        const signedWetness = wetLevel - arrival;

        // The dry sheet only hints at pore structure. The network becomes
        // explicit through faster wet arrival and connected feather deposits,
        // never as bright sticks painted uniformly over wet and dry regions.
        const paperTooth = mixRgb(paper, accent, 0.008 + poreInfluence * 0.025);
        let color = paperTooth;
        if (signedWetness >= 0) {
          const wetInk = mixRgb(ink, accent, 0.06 + poreInfluence * 0.16);
          if (signedWetness <= wetRimSpan) {
            // The newest liquid at the advancing edge is a continuous dark
            // band whose physical width is controlled directly by rimWidth.
            const rimPosition = signedWetness / wetRimSpan;
            color = shadeRgb(wetInk, 0.4 + rimPosition * 0.2);
          } else {
            const absorptionDepth = clamp01(signedWetness / (wetRimSpan * 3));
            color = shadeRgb(wetInk, 0.78 + channel * 0.08 + absorptionDepth * 0.08);
          }
        } else if (signedWetness > -featherSpan) {
          const feather = 1 - (-signedWetness / featherSpan);
          const stipple = resolveCapillaryFeatherStipple(logicalX, logicalY, seedSalt);
          if (stipple < feather * (0.1 + channel * 0.82)) {
            color = mixRgb(paper, ink, 0.22 + channel * 0.46);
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
