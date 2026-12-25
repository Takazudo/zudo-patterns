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
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const PATTERN_NAME = 'flip-dot-ripple-wall';
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'dotPitch',
    label: 'Dot Pitch',
    min: 10,
    max: 32,
    step: 1,
    defaultValue: 18,
  },
  {
    type: 'slider',
    key: 'hingeDepth',
    label: 'Hinge Depth',
    min: 0.2,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'waveWidth',
    label: 'Ripple Width',
    min: 0.08,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    type: 'slider',
    key: 'flipPhase',
    label: 'Flip Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam({ label: 'Dot-Wall Granularity' }),
];

const defaultModulations: Record<string, ParamModulation> = {
  flipPhase: {
    paramKey: 'flipPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // phaseTurns has a one-turn period. A bipolar sawtooth therefore needs a
    // pi depth to traverse exactly one physical ripple cycle per host loop.
    depths: [Math.PI],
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

function wrapPhase(value: number): number {
  const wrapped = value - Math.floor(value / TWO_PI) * TWO_PI;
  return Math.abs(wrapped) < 1e-12 || Math.abs(wrapped - TWO_PI) < 1e-12 ? 0 : wrapped;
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
 * Flip-Dot Ripple Wall — every cell contains a fixed circular cavity and a
 * plate rotating about a horizontal axle. A repeating radial wave drives the
 * plate through pi radians: its projected height collapses at edge-on, its
 * center shifts with hinge depth, and a different indexed face appears after
 * the normal changes sign. Motion never changes the plate radius, separating
 * this mechanism from scale-pulsing dot grids.
 */
// scheme-mode: indexed — cavity, front face, reverse face, and axle use fixed slots
export const flipDotRippleWall: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'indexed',
  displayName: 'Flip-Dot Ripple Wall',
  description:
    'Hinged display discs turn edge-on through a traveling radial ripple, reveal their indexed reverse face, and cast a depth-dependent shadow in each fixed cavity.',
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
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 0.6 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./flip-dot-ripple-wall.frag?raw').then((module) => module.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shortEdge = Math.max(1, Math.min(options.width, options.height));
      return {
        u_dotPitch: shortEdge / Math.max(
          0.001,
          getParam(options, paramDefs, 'dotPitch') * granularity,
        ),
        u_hingeDepth: getParam(options, paramDefs, 'hingeDepth'),
        u_waveWidth: getParam(options, paramDefs, 'waveWidth'),
        u_flipPhase: getParam(options, paramDefs, 'flipPhase'),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const dotPitch = getParam(options, paramDefs, 'dotPitch');
    const hingeDepth = getParam(options, paramDefs, 'hingeDepth');
    const waveWidth = getParam(options, paramDefs, 'waveWidth');
    const flipPhase = wrapPhase(getParam(options, paramDefs, 'flipPhase'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const shortEdge = Math.max(1, Math.min(width, height));
    const pitch = shortEdge / Math.max(0.001, dotPitch * granularity);
    const phaseTurns = flipPhase / TWO_PI;

    const wall = hexToRgb(paletteAt(colorScheme, 0)) as Rgb;
    const cavity = hexToRgb(paletteAt(colorScheme, 1)) as Rgb;
    const frontFace = hexToRgb(paletteAt(colorScheme, 2)) as Rgb;
    const reverseFace = hexToRgb(paletteAt(colorScheme, 5)) as Rgb;
    const axle = hexToRgb(paletteAt(colorScheme, 4)) as Rgb;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const qy = (y + 0.5 - height * 0.5) / pitch;
      const cellY = Math.floor(qy + 0.5);
      const localY = qy - cellY;
      for (let x = 0; x < width; x++) {
        const qx = (x + 0.5 - width * 0.5) / pitch;
        const cellX = Math.floor(qx + 0.5);
        const localX = qx - cellX;

        const radialCell = Math.hypot(cellX, cellY);
        const waveCoordinate = radialCell * 0.21 - phaseTurns;
        const waveDistance = Math.abs(fract(waveCoordinate + 0.5) - 0.5);
        const flipAmount = 1 - smoothstep(waveWidth * 0.18, waveWidth, waveDistance);
        const hingeAngle = Math.PI * flipAmount;
        const normal = Math.cos(hingeAngle);
        const depth = Math.sin(hingeAngle);
        const projectedHeight = 0.38 * (0.065 + Math.abs(normal) * 0.935);
        const shiftedY = localY - depth * hingeDepth * 0.075;

        const cavityDistance = Math.hypot(localX, localY);
        let color = wall;
        if (cavityDistance <= 0.435) {
          const cavityShade = 0.64 + 0.2 * (1 - cavityDistance / 0.435);
          color = mixRgb(wall, cavity, cavityShade);
        }

        const ellipse = (localX / 0.38) ** 2 + (shiftedY / projectedHeight) ** 2;
        if (ellipse <= 1) {
          const face = normal >= 0 ? frontFace : reverseFace;
          const faceShade = 0.58 + Math.abs(normal) * 0.38 - depth * hingeDepth * 0.08;
          color = mixRgb(cavity, face, faceShade);
        }

        // When the plate is almost edge-on, its physical rim and two axle
        // shoulders remain visible even though the projected face collapses.
        const edgeOn = Math.abs(normal) < 0.2;
        const rim = edgeOn && Math.abs(shiftedY) < 0.038 && Math.abs(localX) < 0.4;
        const leftPin = Math.hypot(localX + 0.405, localY) < 0.038;
        const rightPin = Math.hypot(localX - 0.405, localY) < 0.038;
        if (rim || leftPin || rightPin) color = axle;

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
