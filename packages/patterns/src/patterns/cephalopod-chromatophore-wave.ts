import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { hash33 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

interface ChromatophoreSample {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly pigmentHash: number;
  readonly shapePhaseA: number;
  readonly shapePhaseB: number;
  readonly variant: number;
}

const PATTERN_NAME = 'cephalopod-chromatophore-wave';
const TWO_PI = Math.PI * 2;
const HOST_PHASE_DEPTH = Math.PI;
const CARRIER_LIMIT = 6.2832;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Chromatophore Density',
    min: 7,
    max: 26,
    step: 1,
    defaultValue: 14,
  },
  {
    type: 'slider',
    key: 'waveLength',
    label: 'Camouflage Wavelength',
    min: 0.25,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'expansionRange',
    label: 'Expansion Range',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'camouflagePhase',
    label: 'Camouflage Phase',
    min: -CARRIER_LIMIT,
    max: CARRIER_LIMIT,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Cell Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  camouflagePhase: {
    paramKey: 'camouflagePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // The bipolar source covers -depth..+depth. A π depth maps that span to
    // one 2π muscular wave crossing; 2π would run two crossings and make
    // the .25/.75 host samples the same physical coverage state.
    depths: [HOST_PHASE_DEPTH],
  },
};

function fract(value: number): number {
  return value - Math.floor(value);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/**
 * Float32/uint32-exact twin of GLSL
 * `hash33(vec3(cell, layoutSeed + salt * 4096)).x`.
 * Transcendental sine hashes are unsuitable for a Voronoi ownership field:
 * a tiny backend precision difference becomes a completely different cell.
 */
export function cephalopodCellHash(
  x: number,
  y: number,
  salt: number,
  layoutSeed: number,
): number {
  return hash33(x, y, layoutSeed + salt * 4096)[0];
}

export function cephalopodPaletteLayoutSeed(rgb: Rgb): number {
  return Math.floor(rgb[0] / 16) * 256
    + Math.floor(rgb[1] / 16) * 16
    + Math.floor(rgb[2] / 16);
}

function sampleChromatophore(
  qx: number,
  qy: number,
  layoutSeed: number,
): ChromatophoreSample {
  const baseX = Math.floor(qx);
  const baseY = Math.floor(qy);
  let nearestDistanceSquared = Number.POSITIVE_INFINITY;
  let sample: ChromatophoreSample = {
    deltaX: 0,
    deltaY: 0,
    centerX: 0,
    centerY: 0,
    pigmentHash: 0,
    shapePhaseA: 0,
    shapePhaseB: 0,
    variant: 0,
  };

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cellX = baseX + ox;
      const cellY = baseY + oy;
      const centerX = cellX + 0.2 + cephalopodCellHash(cellX, cellY, 1, layoutSeed) * 0.6;
      const centerY = cellY + 0.2 + cephalopodCellHash(cellX, cellY, 2, layoutSeed) * 0.6;
      const deltaX = qx - centerX;
      const deltaY = qy - centerY;
      const distanceSquared = deltaX * deltaX + deltaY * deltaY;
      if (distanceSquared < nearestDistanceSquared) {
        nearestDistanceSquared = distanceSquared;
        sample = {
          deltaX,
          deltaY,
          centerX,
          centerY,
          pigmentHash: cephalopodCellHash(cellX, cellY, 3, layoutSeed),
          shapePhaseA: cephalopodCellHash(cellX, cellY, 4, layoutSeed) * TWO_PI,
          shapePhaseB: cephalopodCellHash(cellX, cellY, 5, layoutSeed) * TWO_PI,
          variant: Math.floor(cephalopodCellHash(cellX, cellY, 6, layoutSeed) * 3),
        };
      }
    }
  }

  return sample;
}

function wrapPhase(value: number): number {
  const wrapped = value - Math.floor(value / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
}

/**
 * Cephalopod Chromatophore Wave — each seeded pigment organ keeps one fixed
 * color and irregular outline. A diagonal host-driven muscular wave changes
 * only its radius, exposing and covering actual dermal area rather than hue-
 * cycling a fixed cellular mosaic.
 */
// scheme-mode: cyclic — stable per-cell pigments walk the palette while coverage changes
export const cephalopodChromatophoreWave: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Cephalopod Chromatophore Wave',
  description:
    'Irregular fixed-color pigment organs physically spread and retract across pale skin as a coordinated diagonal camouflage wave travels through the chromatophore field.',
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
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./cephalopod-chromatophore-wave.frag?raw')
      .then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const baseCellScale = getParam(options, paramDefs, 'cellScale');
      return {
        u_cellScale: baseCellScale * getParam(options, paramDefs, 'granularity'),
        // Cell-space wavelength stays tied to the unscaled density. This lets
        // granularity multiply the entire physical field (cells and muscular
        // wave) under oversampling instead of enlarging only the organ lattice.
        u_waveLength: baseCellScale * getParam(options, paramDefs, 'waveLength'),
        u_expansionRange: getParam(options, paramDefs, 'expansionRange'),
        u_camouflagePhase: getParam(options, paramDefs, 'camouflagePhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const colors = [hexToRgb(bg) as [number, number, number], ...fg];
    const layoutSeed = cephalopodPaletteLayoutSeed(colors[1]);

    const baseCellScale = getParam(options, paramDefs, 'cellScale');
    const cellScale = baseCellScale * getParam(options, paramDefs, 'granularity');
    const waveLength = Math.max(0.001, getParam(options, paramDefs, 'waveLength'));
    const expansionRange = getParam(options, paramDefs, 'expansionRange');
    const camouflagePhase = wrapPhase(
      getParam(options, paramDefs, 'camouflagePhase'),
    );
    const minDim = Math.max(1, Math.min(width, height));
    const centerX = width * 0.5;
    const centerY = height * 0.5;
    const cellPerPixel = cellScale / minDim;
    const antiAlias = Math.min(0.09, Math.max(0.012, (cellScale / minDim) * 0.42));
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const qy = (y + 0.5 - centerY) * cellPerPixel;
      for (let x = 0; x < width; x++) {
        // Multiply by the combined cells-per-pixel ratio. This makes the
        // mathematically equivalent 400×g1 and 1200×g3 center-crop domains
        // byte-identical: both use the same local pixel coordinate and 14/400
        // equals 42/1200 before the multiply. Splitting divide then multiply
        // retained scale-dependent roundoff near Voronoi ownership boundaries.
        const qx = (x + 0.5 - centerX) * cellPerPixel;
        const cell = sampleChromatophore(qx, qy, layoutSeed);
        const waveCoordinate = (
          cell.centerX * 0.82 + cell.centerY * 0.57
        ) / (baseCellScale * waveLength);
        const wave = 0.5 + 0.5 * Math.cos(
          camouflagePhase - TWO_PI * waveCoordinate,
        );

        // Radius, and therefore covered area, is the only phase-dependent
        // visual state. The cell hash selects pigment independently below.
        const radius = 0.12 + expansionRange * (0.055 + 0.245 * wave);
        const angle = Math.atan2(cell.deltaY, cell.deltaX);
        const irregularity = 1
          + 0.14 * Math.sin(angle * (5 + cell.variant) + cell.shapePhaseA)
          + 0.075 * Math.sin(angle * (8 + cell.variant) + cell.shapePhaseB);
        const boundary = radius * irregularity;
        const distanceToCenter = Math.hypot(cell.deltaX, cell.deltaY);
        const coverage = 1 - smoothstep(
          boundary - antiAlias,
          boundary + antiAlias,
          distanceToCenter,
        );

        const skinAmount = 0.22 + 0.055 * (
          0.5 + 0.5 * Math.sin(qx * 0.73 + qy * 0.41 + 0.37)
        );
        const skin = mixRgb(colors[0], colors[1], skinAmount);
        const pigmentSlot = 2 + Math.min(5, Math.floor(cell.pigmentHash * 6));
        const pigment = colors[pigmentSlot];
        const pigmentStrength = 0.78 + cell.pigmentHash * 0.18;
        const color = mixRgb(skin, pigment, coverage * pigmentStrength);

        const index = (y * width + x) * 4;
        data[index] = clampByte(color[0]);
        data[index + 1] = clampByte(color[1]);
        data[index + 2] = clampByte(color[2]);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
